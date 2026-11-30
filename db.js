/**
 * db.js - Quản lý IndexedDB cục bộ (origin của extension).
 * Hỗ trợ tự động dọn kịch bản cũ theo chính sách (chỉ giữ video đang xem / 24h / 7 ngày / không lưu).
 */
(function (root) {
  'use strict';

  const DB_NAME = 'rexapf_dubber';
  const STORE = 'translations';
  const VERSION = 1;

  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = indexedDB.open(DB_NAME, VERSION);
      } catch (e) {
        dbPromise = null;
        reject(e);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const st = db.createObjectStore(STORE, { keyPath: 'videoId' });
          st.createIndex('updatedAt', 'updatedAt');
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
    return dbPromise;
  }

  function reqToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function get(videoId) {
    const db = await open();
    const st = db.transaction(STORE, 'readonly').objectStore(STORE);
    return (await reqToPromise(st.get(videoId))) || null;
  }

  async function mergeTranslations(videoId, meta, map) {
    const db = await open();
    await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      const st = t.objectStore(STORE);
      const g = st.get(videoId);
      g.onsuccess = () => {
        let rec = g.result;
        if (!rec || rec.trackKey !== meta.trackKey) {
          rec = {
            videoId,
            trackKey: meta.trackKey,
            cueCount: meta.cueCount,
            translations: {},
            createdAt: Date.now()
          };
        }
        Object.assign(rec.translations, map);
        rec.updatedAt = Date.now();
        st.put(rec);
      };
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
    return true;
  }

  async function remove(videoId) {
    const db = await open();
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE);
    await reqToPromise(st.delete(videoId));
  }

  async function count() {
    const db = await open();
    const st = db.transaction(STORE, 'readonly').objectStore(STORE);
    return reqToPromise(st.count());
  }

  /** Ước lượng số video và dung lượng thực tế (bytes) đang lưu trong IndexedDB */
  async function stats() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readonly');
      const cur = t.objectStore(STORE).openCursor();
      let n = 0;
      let bytes = 0;
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          n++;
          try {
            bytes += JSON.stringify(c.value).length * 2;
          } catch (e) { /* ignore */ }
          c.continue();
        }
      };
      t.oncomplete = () => resolve({ count: n, bytes });
      t.onerror = () => reject(t.error);
    });
  }

  async function clear() {
    const db = await open();
    const n = await count();
    const st = db.transaction(STORE, 'readwrite').objectStore(STORE);
    await reqToPromise(st.clear());
    return n;
  }

  /** Xóa toàn bộ video cũ, chỉ giữ lại đúng 1 video đang xem (dùng cho chế độ 'session') */
  async function keepOnly(videoId) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      const cur = t.objectStore(STORE).openCursor();
      let deleted = 0;
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          if (!videoId || c.key !== videoId) {
            c.delete();
            deleted++;
          }
          c.continue();
        }
      };
      t.oncomplete = () => resolve(deleted);
      t.onerror = () => reject(t.error);
    });
  }

  /** Dọn theo thời gian hết hạn (ttlMs) và số lượng tối đa (maxVideos) */
  async function prune({ maxVideos = 50, ttlMs = 0 } = {}) {
    const db = await open();
    const cutoff = ttlMs > 0 ? Date.now() - ttlMs : 0;
    let deleted = 0;

    if (cutoff > 0) {
      deleted += await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, 'readwrite');
        const idx = t.objectStore(STORE).index('updatedAt');
        const cur = idx.openCursor();
        let d = 0;
        cur.onsuccess = () => {
          const c = cur.result;
          if (c) {
            const ts = (c.value && c.value.updatedAt) || 0;
            if (ts < cutoff) {
              c.delete();
              d++;
              c.continue();
            }
          }
        };
        t.oncomplete = () => resolve(d);
        t.onerror = () => reject(t.error);
      });
    }

    if (maxVideos > 0) {
      const total = await count();
      let toDelete = total - maxVideos;
      if (toDelete > 0) {
        deleted += await new Promise((resolve, reject) => {
          const t = db.transaction(STORE, 'readwrite');
          const idx = t.objectStore(STORE).index('updatedAt');
          const cur = idx.openCursor();
          let d = 0;
          cur.onsuccess = () => {
            const c = cur.result;
            if (c && toDelete > 0) {
              c.delete();
              d++;
              toDelete--;
              c.continue();
            }
          };
          t.oncomplete = () => resolve(d);
          t.onerror = () => reject(t.error);
        });
      }
    }

    return deleted;
  }

  root.RexDB = { get, mergeTranslations, remove, count, stats, clear, keepOnly, prune };
})(typeof self !== 'undefined' ? self : this);

# ViệtVoice AI

Extension Chrome / Microsoft Edge (Manifest V3) chuyên **dịch & thuyết minh video sang tiếng Việt bằng AI** trên **4 nền tảng video** (ưu tiên chính **YouTube**, kèm **X / Twitter**, **Xiaohongshu / RedNote** và **Douyin Beta**).

Chạy **100% cục bộ** (Vanilla JS/HTML/CSS, kiến trúc tách biệt từng nền tảng nên sửa nền tảng phụ không ảnh hưởng YouTube, không backend trung gian, không thu thập dữ liệu).

## Tính năng nổi bật

- **YouTube (Ưu tiên chính — Tự động theo thời gian thực):** Tách biệt hoàn toàn trong module riêng (`inject.js` + `content.js`). Tự động lấy phụ đề gốc (CC), gom câu thông minh không ngắt ngang xương, dịch lô ưu tiên `4 câu` vào tiếng tức thì, tua timeline mượt, khóa âm lượng tiếng gốc 2 lớp và pill trạng thái nổi hỗ trợ Fullscreen.
- **X / Twitter (`x.com` / `twitter.com`):**
  - **Video trên X (bấm `🎙 Thuyết minh` để chạy):** Nhận diện giọng nói bằng **Faster-Whisper (GPU)** + dịch AI + **VieNeu Local (48kHz)** (hỗ trợ video dài tới 2 tiếng), phụ đề nổi tự co giãn theo khung video.
  - **Bài đăng / Bình luận / Thread:** Nút **✦ Dịch** và **🔊 Đọc** ngay dưới các bài tiếng nước ngoài.
- **Xiaohongshu / RedNote (`xiaohongshu.com`, `rednote.com`):** Bấm **🎙 Thuyết minh** trên video để dịch & thuyết minh bằng Whisper GPU; dịch bài viết & bình luận đa ngôn ngữ (giữ nguyên bộ Prompt tiếng Anh) + đọc VieNeu.
- **Douyin (`douyin.com` — *Thử nghiệm Beta*):** Gắn nút **🎙 Thuyết minh (Beta)** trên video để bật thử thủ công.
- **Linh hoạt API dịch AI:** Hỗ trợ kết nối **RexAPF**, **DeepSeek**, **ChatGPT (OpenAI)** (hoặc bất kỳ endpoint tương thích OpenAI nào), lưu riêng API Key cho từng nhà cung cấp.
- **2 chế độ giọng đọc miễn phí & Tự thích nghi phần cứng:**
  - **VieNeu Local (GPU 48kHz):** 25 giọng tiếng Việt siêu tự nhiên chạy ngay trên máy, miễn phí không giới hạn ký tự. Hỗ trợ **bật/tắt triệt để 1-click ngay trên popup** (0 MB RAM/VRAM khi tắt), **tự chọn cổng rảnh (Auto-Port)**, **tự tối ưu cấu hình theo dung lượng VRAM/CPU** và **bộ cài tự động 1-click** cho máy Windows mới.
  - **Google Translate TTS:** Giọng tiếng Việt miễn phí trực tuyến, tự động dự phòng khi chưa bật server local hoặc dùng trên máy cấu hình thấp.
- **Phụ đề nổi & Tự động dọn bộ nhớ đệm:** Hộp phụ đề tiếng Việt (hoặc song ngữ) kéo thả được, hoạt động cả toàn màn hình; mặc định chỉ giữ kịch bản của video đang xem (tự xóa khi đổi video / đóng trình duyệt) và giải phóng ngay RAM âm thanh sau mỗi câu đọc.

## Hướng dẫn cài đặt

1. Tải mã nguồn về máy (`Code → Download ZIP` rồi giải nén, hoặc `git clone https://github.com/mrbean911/vietvoice-ai.git`).
2. Mở trình duyệt Edge (`edge://extensions`) hoặc Chrome (`chrome://extensions`).
3. Bật **Chế độ nhà phát triển (Developer mode)** → bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục chứa file `manifest.json`.
4. Mở popup **ViệtVoice AI** → bấm **⚙ Cài đặt**:
   - Tab **Dịch & AI**: chọn **RexAPF / DeepSeek / ChatGPT** và nhập API Key của bạn.
   - Tab **Giọng đọc**: chọn **VieNeu Local** → bấm **⬇ Tải & Cài ngay** rồi click đúp file `CaiDat-VieNeu-Local.bat` vừa tải để máy tự cài đặt (Python, PyTorch GPU/CPU, VieNeu, Faster-Whisper) & kết nối tự động (chỉ cần chạy 1 lần duy nhất).
5. Mở **YouTube** hoặc **X (`x.com`)** và trải nghiệm!

## Lịch sử cập nhật (Changelog)

### v3.9.0
- **Tối ưu tốc độ, dung lượng code và độ ổn định theo từng module độc lập (`be-delusional`):**
  - **Module YouTube (cách ly 100%, ưu tiên số 1):** Thêm con trỏ $O(1)$ cho `locate(t)`, biến đếm $O(1)$ `translatedCount` (xóa hoàn toàn `.filter()` toàn mảng mỗi 120ms), memoize `renderOverlay` & `updateStatusPill` (0 DOM write dư) và cache `#movie_player` / `<video>`.
  - **Module X / RedNote / Douyin:** Tách lõi `whisper-dub.js` dùng chung (không nạp trên YouTube), cắt giảm **~50% số dòng** ở `x-content.js` & `cn-video.js`, loại bỏ **100% `setInterval` quét DOM khi nhàn rỗi**, nâng cấp tìm cue lên $O(1)$/$O(\log N)$ (nhanh gấp >10x trên video dài 2 tiếng).
  - **Bộ kiểm thử hồi quy tự động (`tests/regression.test.mjs`):** Chạy `node --test` (0 thư viện ngoài, < 0.2s) kiểm chứng cách ly YouTube, tốc độ tìm cue, parse JSON bị cắt cụt và chống lưu bản dịch cũ RedNote.

### v3.8.0
- **Tinh gọn mã nguồn — Tập trung 4 nền tảng video (ưu tiên chính YouTube):**
  - Gỡ bỏ hoàn toàn mã nguồn & quyền truy cập của **Zhihu** (`manifest.json`, `cn-reader.js`, `background.js`, `popup.js`) giúp extension nhẹ hơn (~150 dòng code dư).
  - Giữ kiến trúc **tách biệt hoàn toàn từng nền tảng** (`inject.js` + `content.js` chỉ dành cho YouTube; `x-*.js` cho X; `cn-*.js` cho RedNote/Douyin) để mọi tinh chỉnh trên nền tảng phụ không bao giờ làm ảnh hưởng YouTube.

### v3.7.2
- **Sửa triệt để lỗi lưu bản dịch cũ trên RedNote / Xiaohongshu:**
  - Tự động xóa hộp bản dịch bài viết & bình luận cũ ngay khi Vue chuyển sang bài khác trên cùng khung DOM.
  - Tra chính xác link video theo `noteId` (`XHS_MAP`), xóa `capturedMediaUrl` khi đổi bài và băm khóa lưu cache theo từng URL video (`xhs_<noteId>_<hash>`) để không bao giờ lẫn bản dịch giữa 2 video.

### v3.7.1
- **Chế độ thuyết minh thông minh theo từng nền tảng (tránh treo/nghẽn GPU khi lướt feed):**
  - **YouTube (có phụ đề CC sẵn):** Giữ nguyên chế độ **tự động thuyết minh** ngay khi mở video.
  - **X (Twitter), Xiaohongshu / RedNote & Douyin (video không có phụ đề sẵn, dùng Whisper GPU):** Chuyển đồng bộ sang chế độ **bấm nút `🎙 Thuyết minh` mới chạy**, giúp lướt bảng tin mượt mà, không bị chạy ngầm hay treo Whisper.

### v3.7.0
- **Mở rộng nền tảng Trung Quốc (Zhihu, RedNote / Xiaohongshu, Douyin Beta):**
  - **Zhihu & RedNote / Xiaohongshu:** Dịch bài viết từng đoạn giữ nguyên ảnh/code/Prompt tiếng Anh, dịch bình luận đa ngôn ngữ, đọc VieNeu và tự động thuyết minh video RedNote bằng Whisper GPU (`language="zh"`).
  - **Douyin (Beta - Thủ công):** Giữ nút bấm thủ công **🎙 Thuyết minh (Beta)** ưu tiên luồng `audio_mp4`, không tự chạy nền khi lướt feed.
- **Tăng tốc khởi động & chống treo:** Lô dịch mở đầu siêu nhanh (`4–5 câu`), đổi `MutationObserver` sang Throttle + bắt sự kiện `play` giúp nút thuyết minh hiện ngay tức thì (~0.2s), thêm `-rw_timeout 15s` và tách bước tải `ffmpeg` ra ngoài khóa GPU.

### v3.2.1
- **Nâng giới hạn độ dài video trên X lên 2 tiếng:** Gỡ mốc cắt 15 phút (`900s` → `7200s`) khi tách âm thanh Whisper và nâng timeout lên 5 phút để thuyết minh trọn vẹn các video dài trên X.

### v3.2.0
- **Pill trạng thái nổi trên trình phát & Đồng bộ bộ nhận diện Logo:** Thêm thông báo nổi góc trên trái video YouTube (*Đang tải phụ đề…* → *Đang dịch phụ đề…* → *Đang thuyết minh* kèm 3 cột sóng âm thanh đỏ), hỗ trợ cả Fullscreen; đồng bộ toàn bộ icon extension (`16/32/48/128px`) theo logo vuông bo góc đỏ ngôi sao 4 cánh.

### v3.1.0
- **Tự động thích nghi theo GPU / VRAM & Cảnh báo máy yếu:** Server tự đo dung lượng VRAM để chọn cấu hình tối ưu (`≥ 8 GB`: full GPU; `4–7 GB`: giảm batch & dùng Whisper `base` tránh tràn VRAM; không có GPU: chạy CPU ONNX/int8) và hiện cảnh báo thân thiện kèm gợi ý Google TTS trong Popup & Cài đặt.

### v3.0.0 – v3.0.1
- **Mở rộng sang X (Twitter — `x.com`):**
  - Tự động gắn nút **✦ Dịch** và **🔊 Đọc** ngay dưới bài đăng / bình luận / thread nước ngoài.
  - Thuyết minh **MỌI video trên X** (kể cả không có phụ đề CC) bằng **Faster-Whisper (GPU)** + dịch AI + **VieNeu Local (48kHz)**, tự co giãn cỡ chữ phụ đề theo khung video và đồng bộ trạng thái trên Popup.

### v2.8.0
- **Tối ưu kéo tua timeline không bị hẫng:** Bổ sung lô dịch nhanh ưu tiên `4 câu` ngay vị trí vừa tua (chạy song song không bị chặn bởi lô nền cũ), chống spam request khi kéo rê (`debounce 180ms`) và bắt nhịp đọc câu sát kế tiếp mượt hơn.

### v2.7.0
- **Cải thiện chất lượng dịch & nối câu tự nhiên:** Gom phụ đề thông minh, tự khử từ lặp ở ranh giới auto-caption, không cắt ngang xương ở từ nối/giới từ; nâng cấp prompt dịch liền mạch không lặp từ giữa 2 câu; giảm độ trễ nối câu (`120ms`).

### v2.6.0
- **Tự động chọn cổng rảnh (Auto-Port) cho VieNeu Local:** Chuyển cổng mặc định sang `18765`, tự quét cổng trống nếu bị phần mềm khác chiếm, nhận diện bằng chữ ký riêng và tự đồng bộ URL về extension.

### v2.5.2
- **Khóa 2 lớp âm lượng tiếng gốc:** Giữ phẳng mức âm lượng tiếng gốc xuyên suốt video khi đang bật thuyết minh, chặn tuyệt đối việc YouTube (*Stable Volume* / đổi chất lượng / quảng cáo) tự đẩy tiếng gốc vọt lên 100%.

### v2.5.1
- **Giao diện hiện đại & Bộ cài tự động 1-click:** Tách gọn Popup điều khiển nhanh và Trang Cài đặt đầy đủ (sidebar + lưới 25 giọng VieNeu Local + hỗ trợ **RexAPF, DeepSeek, ChatGPT**), tự sinh bộ cài `CaiDat-VieNeu-Local.bat` cho máy Windows mới và tự dọn kịch bản cũ/RAM âm thanh.

## Tác giả & Bản quyền

- **Tác giả:** Mr Bean
- **Liên hệ Telegram:** [@toninguyen09](https://t.me/toninguyen09)
- **Phát hành:** Hoàn toàn miễn phí (MIT License) · Vibe coding cùng **Gemini 4 Neon**

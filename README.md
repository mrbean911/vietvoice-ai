# ViệtVoice AI

Extension Chrome / Microsoft Edge (Manifest V3) giúp **tự động lấy phụ đề YouTube, dịch sang tiếng Việt theo thời gian thực bằng AI và thuyết minh giọng Việt tự nhiên**.

Chạy **100% cục bộ** (Vanilla JS/HTML/CSS, không backend trung gian, không thu thập dữ liệu).

## Tính năng nổi bật

- **Dịch phụ đề thông minh bằng AI:** Hỗ trợ kết nối API của **RexAPF**, **DeepSeek**, **ChatGPT (OpenAI)** (hoặc bất kỳ endpoint tương thích OpenAI nào), tự động nhận diện chủ đề & thuật ngữ của video để dịch tự nhiên, súc tích.
- **2 chế độ giọng đọc miễn phí:**
  - **VieNeu Local (GPU 48kHz):** 25 giọng tiếng Việt siêu tự nhiên chạy trực tiếp trên máy (tận dụng NVIDIA GPU hoặc CPU), miễn phí không giới hạn ký tự. Hỗ trợ **bật/tắt triệt để 1-click ngay trên popup** (0 MB RAM/VRAM khi tắt) và **bộ cài tự động 1-click** cho máy Windows mới.
  - **Google Translate TTS:** Giọng tiếng Việt miễn phí trực tuyến, tự động dự phòng khi chưa bật server local.
- **Đồng bộ tốc độ & giữ âm lượng tiếng gốc êm mượt:** Tự chỉnh tốc độ đọc theo nhịp video, giữ tiếng gốc ổn định không bị giật lên xuống giữa các câu.
- **Phụ đề nổi linh hoạt:** Hộp phụ đề tiếng Việt (hoặc song ngữ) kéo thả được, chỉnh cỡ chữ, hoạt động cả ở chế độ toàn màn hình, kèm thanh nút điều khiển nhanh ngay cạnh nút CC của YouTube.
- **Tự động dọn bộ nhớ đệm:** Mặc định chỉ giữ kịch bản của video đang xem (tự xóa khi đổi video / đóng trình duyệt) và giải phóng ngay RAM âm thanh sau mỗi câu đọc.

## Hướng dẫn cài đặt

1. Tải mã nguồn về máy (`Code → Download ZIP` rồi giải nén, hoặc `git clone`).
2. Mở trình duyệt Edge (`edge://extensions`) hoặc Chrome (`chrome://extensions`).
3. Bật **Chế độ nhà phát triển (Developer mode)** → bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục chứa file `manifest.json`.
4. Mở popup **ViệtVoice AI** → bấm **⚙ Cài đặt**:
   - Tab **Dịch & AI**: chọn **RexAPF / DeepSeek / ChatGPT** và nhập API Key của bạn.
   - Tab **Giọng đọc**: chọn **VieNeu Local** → bấm **⬇ Tải & Cài ngay** rồi click đúp file `CaiDat-VieNeu-Local.bat` vừa tải để máy tự cài đặt & kết nối tự động (chỉ cần chạy 1 lần duy nhất).

## Lịch sử cập nhật (Changelog)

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

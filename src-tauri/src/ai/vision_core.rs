//! Чистые функции Vision (без Tauri) — тестируются отдельно.

pub const MAX_IMAGES: usize = 4;
pub const MAX_BYTES: usize = 8 * 1024 * 1024;

/// Определяет формат по сигнатуре файла. Поддерживаются PNG, JPEG, WebP, GIF, BMP.
pub fn sniff(b: &[u8]) -> Option<&'static str> {
    if b.len() >= 8 && b[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        Some("image/png")
    } else if b.len() >= 3 && b[..3] == [0xFF, 0xD8, 0xFF] {
        Some("image/jpeg")
    } else if b.len() >= 12 && &b[..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else if b.len() >= 6 && (&b[..6] == b"GIF87a" || &b[..6] == b"GIF89a") {
        Some("image/gif")
    } else if b.len() >= 2 && &b[..2] == b"BM" {
        Some("image/bmp")
    } else {
        None
    }
}

pub fn ext_for(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "bmp",
    }
}

/// Имя файла без пути и служебных символов.
pub fn sanitize_name(n: &str) -> String {
    let base = n.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = base.chars().filter(|c| !c.is_control()).take(80).collect();
    let s = s.trim().to_string();
    if s.is_empty() { "изображение".into() } else { s }
}

/// Запасная эвристика (если Ollama не сообщила capabilities): умеет ли модель принимать изображения.
pub fn name_looks_vision(model: &str) -> bool {
    let m = model.to_lowercase();
    if ["vision", "llava", "moondream", "minicpm-v", "bakllava", "qwen2.5vl", "qwen3-vl", "qwen2-vl", "-vl", "pixtral", "mistral-small3", "granite3.2-vision"].iter().any(|k| m.contains(k)) {
        return true;
    }
    if m.starts_with("gemma3") && !m.starts_with("gemma3n") {
        // у Gemma 3 зрение есть в 4B/12B/27B; 270M и 1B — только текст
        return !(m.contains("270m") || m.contains(":1b"));
    }
    false
}

/// Распознанный текст: убирает BOM и пустые строки по краям.
pub fn clean_ocr(s: &str) -> String {
    s.trim_start_matches('\u{feff}').lines().map(|l| l.trim_end()).collect::<Vec<_>>().join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sniffing() {
        assert_eq!(sniff(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 0]), Some("image/jpeg"));
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
        assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(sniff(b"GIF89a.."), Some("image/gif"));
        assert_eq!(sniff(b"BM......"), Some("image/bmp"));
        assert_eq!(sniff(b"<svg xmlns"), None);
        assert_eq!(sniff(b"%PDF-1.7"), None);
        assert_eq!(sniff(b""), None);
    }
    #[test]
    fn names() {
        assert_eq!(sanitize_name("C:\\Users\\me\\фото.png"), "фото.png");
        assert_eq!(sanitize_name("../../x.jpg"), "x.jpg");
        assert_eq!(sanitize_name(""), "изображение");
        assert!(sanitize_name(&"a".repeat(500)).len() <= 80);
    }
    #[test]
    fn vision_names() {
        for m in ["llava:7b", "llama3.2-vision:11b", "gemma3:4b", "gemma3:12b", "minicpm-v:8b", "moondream", "qwen2.5vl:7b"] {
            assert!(name_looks_vision(m), "{m}");
        }
        for m in ["gemma3:1b", "gemma3:270m", "qwen3:4b", "llama3.1:8b", "deepseek-r1:8b", "gemma3n:e2b"] {
            assert!(!name_looks_vision(m), "{m}");
        }
    }
    #[test]
    fn ocr_clean() {
        assert_eq!(clean_ocr("\u{feff}строка 1  \r\nстрока 2\n\n"), "строка 1\nстрока 2");
    }
}

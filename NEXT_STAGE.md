# NEXT_STAGE
Последний завершённый этап: PRISM v22 (PC Customization Engine). Конвейер ТЗ «UNIFIED PC & EDUCATION ECOSYSTEM»: v22 → v28.

## Следующий этап: v23 — AI Theme Creator
- Генератор тем по описанию обычным языком через общий AI Engine (providers::chat / router, без отдельного движка): ИИ возвращает JSON палитры и значений ТОЛЬКО из каталога `pc_core::DEFS` (проверка `pc_core::plan`), предпросмотр, список изменений до применения.
- Theme Engine: сохранение пресетов, импорт/экспорт (JSON), курсоры и системные звуки (если реализуемо безопасно), масштабирование — только если поддерживается версией Windows, иначе честно отметить.
- Подбор обоев: только локальные файлы пользователя (без скачивания чужих изображений без согласия).
Далее: v24 виджеты и бэкап, v25 EDU, v26 Vision EDU + планировщик, v27 интеграция с AI Engine, v28 финальная полировка.

## Команды
- Версия: `python3 tools/setver.py <N> .`; `npm install`, `npm run build`, `npm test`, `cargo test --lib --manifest-path src-tauri/Cargo.toml`, `npm run tauri build`.

## Проверки v22 (среда без сети и Rust)
- `npm test` 13/13; `tsc --noEmit` (strict, временные заглушки типов) без ошибок; парность скобок в Rust; сверка команд Tauri. Не запускались: vite build, cargo check/test, Tauri build, установщик, применение настроек на Windows. Новые Rust-тесты (`pc_core.rs`) написаны, но не выполнялись.

# NEXT_STAGE
v28–v32: код написан, на Windows не проверен (PARTIAL).
Проверить: виджет (прозрачность окна, перетаскивание, восстановление после перезапуска), загрузку qwen3.5:0.8b, вид настроек.
Не сделано в v32: погода (нужен сетевой источник).
Следующий этап: v33 — AI, Router и Agent.


## Next: validate v33 model storage
1. Build on Windows and verify the folder picker.
2. Select a secondary drive and verify GGUF/Whisper download, listing, launch, and deletion.
3. Close Ollama fully, launch it through PRISM, pull a test model, and verify files appear under the selected folder's `ollama` subdirectory.
4. Test drive unavailable, destination conflict, cancellation, and rollback behavior.
5. Plan a separate safe migration for existing Ollama blobs; do not delete the original store until hashes and model inventory are verified.


## v33.0.0 — пользовательский путь хранения моделей
Реализовано в исходниках:
- Настройка папки моделей в Settings с системным выбором папки Windows.
- Перенос PRISM-managed файлов из прежней папки в новую с предварительной проверкой конфликтов, копированием и проверкой размеров.
- GGUF и Whisper используют общий выбранный каталог.
- При запуске Ollama кнопкой PRISM задаётся `OLLAMA_MODELS=<selected>\ollama`.
- Если выбрана пользовательская папка, загрузка Ollama блокируется, пока PRISM не подтвердит, что Ollama запущена его процессом с нужным путём.

Ограничения/проверки:
- Существующие модели Ollama из `%USERPROFILE%\.ollama\models` автоматически не переносятся; оригинал сохраняется.
- Сборка и тесты не подтверждены в этой среде: npm-зависимости не удалось полностью установить, Rust toolchain отсутствует.
- Обязателен Windows smoke test перед релизом.

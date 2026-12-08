fn main() {
    for (name, default) in [("PRISM_COMMIT", "unknown"), ("PRISM_RUN", "local")] {
        println!("cargo:rerun-if-env-changed={name}");
        let value = std::env::var(name).unwrap_or_else(|_| default.into());
        println!("cargo:rustc-env={name}={value}");
    }
    tauri_build::build()
}

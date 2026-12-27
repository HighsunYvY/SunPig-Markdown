fn main() {
    println!("cargo:rerun-if-changed=gen/package.json");
    tauri_build::build()
}

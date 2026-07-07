// LFE Mindlink desktop shell entrypoint.
//
// Launches the Node engine (packaged as a sidecar binary, see
// tauri.conf.json's bundle.externalBin) on startup and kills it when the app
// exits. See plan Section 9.1 for the reasoning behind this shape.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::sync::Mutex;
use tauri::path::BaseDirectory;
use tauri::{Manager, RunEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

struct EngineProcess(Mutex<Option<CommandChild>>);

/// Vault location: env override first; in dev builds the repo's seed vault;
/// installed builds default to a normal user directory (plan Section 9.1
/// "Data") which the engine creates on first run.
fn vault_path() -> String {
    if let Ok(v) = std::env::var("MINDLINK_VAULT").or_else(|_| std::env::var("VAULTMIND_VAULT")) {
        return v;
    }
    if cfg!(debug_assertions) {
        return format!("{}/../vault", env!("CARGO_MANIFEST_DIR"));
    }
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .unwrap_or_else(|_| ".".into());
    format!("{}/Mindlink/vault", home)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let mut cmd = app
                .shell()
                .sidecar("mindlink-engine")?
                .args([vault_path()]);

            // better_sqlite3.node ships as a bundle resource (it can't live
            // inside the single-executable engine); tell the engine where.
            if let Ok(native) = app
                .path()
                .resolve("binaries/better_sqlite3.node", BaseDirectory::Resource)
            {
                if native.exists() {
                    cmd = cmd.envs(HashMap::from([(
                        "MINDLINK_SQLITE_NATIVE".to_string(),
                        native.to_string_lossy().to_string(),
                    )]));
                }
            }

            let (mut rx, child) = cmd.spawn()?;
            app.manage(EngineProcess(Mutex::new(Some(child))));

            // Forward engine output to the shell's own stdout for debugging.
            tauri::async_runtime::spawn(async move {
                while let Some(event) = rx.recv().await {
                    match event {
                        CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                            print!("[engine] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Terminated(status) => {
                            eprintln!("[engine] exited with code {:?}", status.code);
                        }
                        _ => {}
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building LFE Mindlink")
        .run(|app, event| {
            // Window closed -> app exits -> take the child down with us.
            if let RunEvent::Exit = event {
                if let Some(child) = app.state::<EngineProcess>().0.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}

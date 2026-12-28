// Shared by MCP discovery, direct dispatch, and the in-editor assistant.
// Test controls (play, stop, input, camera) follow the "Play and input" switch
// under Permissions. Running arbitrary Luau, plugins and editor menus stay manual.
pub fn human_only(name: &str) -> bool {
    matches!(name, "ui_action" | "execute_luau" | "run_luau" | "load_plugin"
        | "reload_plugin" | "unload_plugin")
}

#[test]
fn only_code_plugins_and_menus_stay_manual() {
    for name in ["ui_action","execute_luau","run_luau","load_plugin","reload_plugin","unload_plugin"] {
        assert!(human_only(name));
    }
    for name in ["play","stop","send_input","set_camera","frame_shot","observer_view","set_source","create_instance","read_output"] {
        assert!(!human_only(name));
    }
}

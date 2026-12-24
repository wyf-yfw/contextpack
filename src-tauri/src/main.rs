// Windows release 构建时隐藏额外的控制台窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    contextpack_lib::run()
}

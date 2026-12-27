use super::*;

#[tauri::command]
pub async fn save_preset(files: State<'_, Files>, name: String, json: String) -> Result<bool> {
    work(files, move |_| {
        if json.len() > 32_768 {
            return Err("排版预设过大。".into());
        }
        let preset: serde_json::Value = serde_json::from_str(&json)
            .map_err(|_| "无法读取排版预设。")?;
        if preset["version"].as_u64() != Some(1)
            || preset["name"].as_str() != Some(name.as_str())
            || !preset["format"].is_object()
        {
            return Err("排版预设格式有误。".into());
        }
        let stem = if component(&name) { &name } else { "排版预设" };
        let Some(path) = FileDialog::new()
            .set_title("导出排版预设")
            .add_filter("JSON", &["json"])
            .set_file_name(format!("{stem}.json"))
            .save_file()
        else {
            return Ok(false);
        };
        let target = destination(path, &["json"])?;
        let overwrite = exists(&target)?;
        publish(stage(&target, json.as_bytes())?, &target, overwrite)?;
        Ok(true)
    }).await
}

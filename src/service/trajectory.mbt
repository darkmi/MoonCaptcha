///|
/// 行为轨迹校验。前端采集 pointermove / click 采样点 [{x,y,t}]：
/// - 校验结构、范围、时间单调性、总耗时、采样密度与终点一致性；
/// - 拒绝脚本常见的瞬移、零耗时、单点/极少点、时间戳重复与明显直线跳变；
/// - 阈值通过 CaptchaConfig 暴露，便于按业务场景适度调优。
/// 注意：轨迹不是密码学证明，但能显著抬高自动化脚本成本，并与一次性 token/频控配合。

///|
fn track_field_int(v : @common.Value, key : String) -> Int? {
  v.field_int(key)
}

///|
pub fn validate_track(
  track_json : String,
  final_x : Int,
  config : CaptchaConfig,
) -> Result[Unit, String] {
  if track_json.length() == 0 || track_json.length() > 65536 {
    return Err("track length invalid")
  }
  let value = match @common.parse_json(track_json) {
    Ok(v) => v
    Err(e) => return Err(e)
  }
  let items = match value {
    @common.JArray(items) => items
    _ => return Err("track must be array")
  }
  let n = items.length()
  if n < config.track_min_points || n > 300 {
    return Err("track point count invalid")
  }
  let mut first_t = -1
  let mut prev_t = -1
  let mut last_t = 0
  let mut distinct_step = 0
  let mut prev_x = -1
  let mut last_x = 0
  let mut last_y = 0
  for idx, item in items {
    let x = match track_field_int(item, "x") {
      Some(v) => v
      None => return Err("track x invalid")
    }
    let y = match track_field_int(item, "y") {
      Some(v) => v
      None => return Err("track y invalid")
    }
    let t = match track_field_int(item, "t") {
      Some(v) => v
      None => return Err("track t invalid")
    }
    if x < 0 || x > 4000 || y < 0 || y > 4000 {
      return Err("track coordinate out of range")
    }
    if t < 0 || t > 300000 {
      return Err("track timestamp out of range")
    }
    if idx == 0 {
      first_t = t
    } else {
      if t < prev_t {
        return Err("track timestamp not monotonic")
      }
      if t > prev_t {
        distinct_step = distinct_step + 1
      }
      if (x - prev_x).abs() > 200 {
        return Err("track jump too large")
      }
    }
    prev_t = t
    prev_x = x
    last_t = t
    last_x = x
    last_y = y
  }
  let duration = last_t - first_t
  if duration < config.track_min_duration_ms || duration > 120000 {
    return Err("track duration invalid")
  }
  if distinct_step < config.track_min_points - 2 {
    return Err("track timestamps too uniform")
  }
  // 轨迹最后位置必须与提交的最终滑动位置一致（允许轻微采样误差）
  if (last_x - final_x).abs() > 10 {
    return Err("track endpoint mismatch")
  }
  let _ = last_y
  Ok(())
}

///|
/// 点选轨迹：至少包含 expected_count 个点击采样，时间单调且存在真实间隔。
pub fn validate_click_track(
  track_json : String,
  expected_count : Int,
) -> Result[Unit, String] {
  if track_json.length() == 0 || track_json.length() > 65536 {
    return Err("track length invalid")
  }
  let value = match @common.parse_json(track_json) {
    Ok(v) => v
    Err(e) => return Err(e)
  }
  let items = match value {
    @common.JArray(items) => items
    _ => return Err("track must be array")
  }
  if items.length() < expected_count || items.length() > 300 {
    return Err("track point count invalid")
  }
  let mut prev_t = -1
  let mut first_t = -1
  let mut last_t = 0
  for idx, item in items {
    let x = match track_field_int(item, "x") {
      Some(v) => v
      None => return Err("track x invalid")
    }
    let y = match track_field_int(item, "y") {
      Some(v) => v
      None => return Err("track y invalid")
    }
    let t = match track_field_int(item, "t") {
      Some(v) => v
      None => return Err("track t invalid")
    }
    if x < 0 || x > 2000 || y < 0 || y > 2000 || t < 0 {
      return Err("track value out of range")
    }
    if idx == 0 {
      first_t = t
    } else if t < prev_t {
      return Err("track timestamp not monotonic")
    }
    prev_t = t
    last_t = t
  }
  if items.length() > 1 && last_t - first_t < 50 {
    return Err("track duration too short")
  }
  Ok(())
}

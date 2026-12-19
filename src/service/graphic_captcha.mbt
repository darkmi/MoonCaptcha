///|
/// 图形验证码回退（无脚本/无障碍/受限环境）：
/// - 服务端用 CSPRNG 选取字符，绘制到 PNG（内置 5x7 点阵，无需外部字体）；
/// - 答案只存服务端缓存，get 响应绝不返回答案；
/// - 简单噪声/扭曲干扰 + 一次性 token + 过期 + 频控；
/// - 提供不依赖 JS 的 check/verify 接入语义（表单直传 code）。

///|
/// 16 字符点阵字库（每字符 7 行 x 5 列，按行拼接为 35 位字符串）。
let graphic_font : Array[String] = [
  "01110100011000111111100011000110001", // A
  "11110100011000111110100011000111110", // B
  "01110100011000010000100001000101110", // C
  "11110100011000110001100011000111110", // D
  "11111100001000011110100001000011111", // E
  "11111100001000011110100001000010000", // F
  "01110100011000010111100011000101110", // G
  "10001100011000111111100011000110001", // H
  "00111000100001000010000101001001100", // J
  "10001100101010011000101001001010001", // K
  "10000100001000010000100001000011111", // L
  "10001110111010110101100011000110001", // M
  "10001110011010110011100011000110001", // N
  "11110100011000111110100001000010000", // P
  "01110100011000110001101010010001101", // Q
  "11110100011000111110101001001010001", // R
]

///|
fn charset_index(charset : String, ch : Char) -> Int? {
  let arr = charset.to_array()
  for i, c in arr {
    if c == ch {
      return Some(i)
    }
  }
  None
}

///|
fn fill_rect(
  buf : @image.PixelBuffer,
  x0 : Int,
  y0 : Int,
  w : Int,
  h : Int,
  color : Int,
) -> Unit {
  for y in y0..<(y0 + h) {
    for x in x0..<(x0 + w) {
      buf.set_rgb(x, y, color)
    }
  }
}

///|
/// 生成图形验证码并写入缓存；返回仅含图片与 token 的响应。
pub fn graphic_get(
  config : CaptchaConfig,
  rng : @common.Rng,
  cache : &@cache.Cache,
) -> Result[@protocol.GetResponse, String] {
  let charset = config.graphic_charset
  if charset.length() == 0 || graphic_font.length() == 0 {
    return Err("图形验证码字符集未配置")
  }
  let length = config.graphic_length
  if length <= 0 || length > 8 {
    return Err("图形验证码长度非法")
  }
  let pool_arr = charset.to_array()
  let chars : Array[Char] = []
  for _i in 0..<length {
    // 从字体覆盖的前 16 个字符中选取（charset 需为对应字符集）
    let idx = rng.next_bounded(
      if pool_arr.length() < graphic_font.length() {
        pool_arr.length()
      } else {
        graphic_font.length()
      },
    )
    chars.push(pool_arr[idx])
  }
  let token = rng.uuid()
  if rng.has_failed() {
    return Err(ENTROPY_UNAVAILABLE)
  }
  let w = 160
  let h = 56
  let bg_r = rng.random_range(225, 256)
  let bg_g = rng.random_range(225, 256)
  let bg_b = rng.random_range(225, 256)
  let bg = (0xFF << 24) | (bg_r << 16) | (bg_g << 8) | bg_b
  let buf = @image.PixelBuffer::make(w, h, bg)
  // 背景噪声点
  for _i in 0..<160 {
    let x = rng.next_bounded(w)
    let y = rng.next_bounded(h)
    let shade = rng.random_range(150, 235)
    let c = (0xFF << 24) | (shade << 16) | (shade << 8) | shade
    buf.set_rgb(x, y, c)
  }
  // 绘制字符
  let answer_buf = StringBuilder()
  for i, ch in chars {
    answer_buf.write_char(ch)
    let gidx = match charset_index(charset, ch) {
      Some(v) => v
      None => i % graphic_font.length()
    }
    let glyph = graphic_font[gidx % graphic_font.length()]
    let scale = 4
    let base_x = 14 + i * 34 + rng.random_range(-3, 4)
    let base_y = 12 + rng.random_range(-4, 5)
    let r = rng.random_range(10, 90)
    let g = rng.random_range(10, 90)
    let b = rng.random_range(10, 90)
    let fg = (0xFF << 24) | (r << 16) | (g << 8) | b
    for row in 0..<7 {
      for col in 0..<5 {
        if glyph[row * 5 + col] == '1' {
          fill_rect(
            buf,
            base_x + col * scale,
            base_y + row * scale,
            scale,
            scale,
            fg,
          )
        }
      }
    }
  }
  // 干扰线（3 条）
  for _i in 0..<3 {
    let mut x = rng.next_bounded(w)
    let mut y = rng.next_bounded(h)
    let dx = rng.random_range(-8, 9)
    let dy = rng.random_range(-2, 3)
    let c = (0xFF << 24) |
      (rng.random_range(80, 180) << 16) |
      (rng.random_range(80, 180) << 8) |
      rng.random_range(80, 180)
    for _step in 0..<30 {
      buf.set_rgb(x, y, c)
      x = x + dx
      y = y + dy
      if x < 0 || x >= w || y < 0 || y >= h {
        break
      }
    }
  }
  if rng.has_failed() {
    return Err(ENTROPY_UNAVAILABLE)
  }
  let answer = answer_buf.to_string()
  cache.set(captcha_key(token), answer, config.expires_in_seconds)
  Ok({
    captcha_type: "graphic",
    original_image_base64: @common.base64_encode(
      @image.encode_png(buf.to_png_image()),
    ),
    jigsaw_image_base64: "",
    word_list: None,
    token,
    secret_key: "",
  })
}

///|
fn normalize_code(s : String) -> String {
  // 去首尾空白并转大写（ASCII 场景）
  let trimmed = s.trim()
  let buf = StringBuilder()
  for c in trimmed.iter() {
    if c >= 'a' && c <= 'z' {
      buf.write_char((c.to_int() - 32).to_char().unwrap())
    } else {
      buf.write_char(c)
    }
  }
  buf.to_string()
}

///|
/// 校验图形验证码；`user_code` 可以是纯文本或 {"code":"..."}。
pub fn graphic_check(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  token : String,
  user_code : String,
  client_id? : String = "",
) -> @protocol.ResponseModel {
  let stored = match cache.take(captcha_key(token)) {
    Some(s) => s
    None => return @protocol.ResponseModel::error(@protocol.ApiCaptchaInvalid)
  }
  let code = if user_code.trim().has_prefix("{") {
    match @common.parse_json(user_code) {
      Ok(v) => v.field_str("code").unwrap_or("")
      Err(_) => user_code
    }
  } else {
    user_code
  }
  let normalized = normalize_code(code)
  if normalized.length() == 0 || normalized != normalize_code(stored) {
    return @protocol.ResponseModel::error(@protocol.ApiCaptchaCoordinateError)
  }
  store_second_verification(
    config,
    cache,
    token,
    normalized,
    "",
    "graphic",
    client_id,
  )
}

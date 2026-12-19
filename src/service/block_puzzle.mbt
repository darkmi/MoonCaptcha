///|
/// 滑动拼图（blockPuzzle）服务逻辑。
/// 逐条对照 BlockPuzzleCaptchaServiceImpl 移植，协议细节见 docs/aj-captcha-analysis.md §5。
/// 图像抠图见 image 包；本文件只负责坐标生成、校验与令牌生命周期。

///|
/// 随机生成拼图坐标，对齐 generateJigsawPoint：
/// - x ∈ [200, width - jigsawWidth - 200)
/// - y：height - jigsawHeight <= 0 时恒为 5（标准 155 高底图 + 310 高模板的既有约定，
///   前端组件硬编码提交 y=5.0）
/// - aes 开启时生成 16 位随机密钥
/// 修正：width 不足时 Java 会因 nextInt(负数) 抛异常，这里回退 x = 5。
pub fn generate_jigsaw_point(
  rng : @common.Rng,
  width : Int,
  height : Int,
  jigsaw_width : Int,
  jigsaw_height : Int,
  aes_enabled : Bool,
) -> @protocol.Point {
  let secret_key = if aes_enabled { rng.random_string(16) } else { "" }
  let x = if width - jigsaw_width <= 0 {
    5
  } else {
    let bound = width - jigsaw_width - 200
    if bound <= 0 {
      5
    } else {
      200 + rng.next_bounded(bound)
    }
  }
  let y = if height - jigsaw_height <= 0 {
    5
  } else {
    5 + rng.next_bounded(height - jigsaw_height)
  }
  @protocol.Point::make(x, y, secret_key)
}

///|
/// get 流程的存储步骤：图像由集成层生成后，把坐标写入缓存（TTL 120s）。
pub fn block_puzzle_store(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  token : String,
  point : @protocol.Point,
) -> Unit {
  cache.set(
    captcha_key(token),
    point.to_captcha_json(),
    config.expires_in_seconds,
  )
}

///|
/// check 流程，对齐 BlockPuzzleCaptchaServiceImpl#check：
/// 1. token 查缓存，**取出后立即删除**（一次性）
/// 2. 用存储的 secretKey 解密前端 pointJson
/// 3. 比较：|Δx| ≤ slip_offset 且 y 严格相等（坐标均截断为 int）
/// 4. 通过后生成 captchaVerification = AES(token---pointJson) 存缓存（TTL 180s）
pub fn block_puzzle_check(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  token : String,
  point_json : String,
  track_json? : String? = None,
  client_id? : String = "",
) -> @protocol.ResponseModel {
  let key = captcha_key(token)
  // 原子取出并删除：验证码只用一次，避免并发重放
  let stored = match cache.take(key) {
    Some(s) => s
    None => return @protocol.ResponseModel::error(@protocol.ApiCaptchaInvalid)
  }
  let point = match @protocol.Point::parse_captcha_json(stored) {
    Ok(p) => p
    Err(_) =>
      return @protocol.ResponseModel::error_msg(
        Error,
        "验证码坐标解析失败",
      )
  }
  let user_json = match @crypto.aes_decrypt(point_json, point.secret_key()) {
    Some(s) => s
    None =>
      return @protocol.ResponseModel::error_msg(
        Error,
        "验证码坐标解析失败",
      )
  }
  let user_point = match @protocol.Point::parse_captcha_json(user_json) {
    Ok(p) => p
    Err(_) =>
      return @protocol.ResponseModel::error_msg(
        Error,
        "验证码坐标解析失败",
      )
  }
  let offset = config.slip_offset
  if point.x() - offset > user_point.x() ||
    user_point.x() > point.x() + offset ||
    point.y() != user_point.y() {
    return @protocol.ResponseModel::error(@protocol.ApiCaptchaCoordinateError)
  }
  // 行为轨迹校验：低层直接调用未传 track_json 时保持向后兼容；
  // 门面 CaptchaService 总会传入（即使为空串），默认配置要求轨迹。
  match track_json {
    Some(tj) =>
      if config.track_required || tj.length() > 0 {
        if tj.length() == 0 {
          return @protocol.ResponseModel::error(@protocol.ApiCaptchaTrackError)
        }
        match validate_track(tj, user_point.x(), config) {
          Ok(_) => ()
          Err(_) =>
            return @protocol.ResponseModel::error(
              @protocol.ApiCaptchaTrackError,
            )
        }
      }
    None => ()
  }
  store_second_verification(
    config,
    cache,
    token,
    user_json,
    point.secret_key(),
    "blockPuzzle",
    client_id,
  )
}

///|
/// check 成功后的共用收尾：生成二次校验凭证并写入缓存，返回成功响应。
/// 明文为 token + "---" + 解密后的 pointJson 原串（不得重新序列化）。
pub fn store_second_verification(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  token : String,
  point_json : String,
  secret_key : String,
  captcha_type : String,
  client_id : String,
) -> @protocol.ResponseModel {
  let verification = match
    @crypto.aes_encrypt(token + "---" + point_json, secret_key) {
    Some(v) => v
    None => return @protocol.ResponseModel::error_msg(Error, "AES加密失败")
  }
  // 绑定 token、类型与客户端上下文；verify 时校验并原子消费
  let meta = "{\"token\":" +
    @common.json_escape_string(token) +
    ",\"captchaType\":" +
    @common.json_escape_string(captcha_type) +
    ",\"clientId\":" +
    @common.json_escape_string(client_id) +
    "}"
  cache.set(
    second_captcha_key(verification),
    meta,
    config.second_expires_in_seconds,
  )
  @protocol.ResponseModel::success_data(
    @protocol.check_success_data(captcha_type, token),
  )
}

///|
/// verification 流程（业务后端二次校验），对齐 BlockPuzzleCaptchaServiceImpl#verification：
/// 凭证存在即通过，**取出后立即删除**（防重放）。
pub fn block_puzzle_verification(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  captcha_verification : String,
  client_id? : String = "",
) -> @protocol.ResponseModel {
  verification(
    config,
    cache,
    captcha_verification,
    client_id~,
    captcha_type="blockPuzzle",
  )
}

///|
/// verification 的共用实现（blockPuzzle 与 clickWord 完全一致）。
pub fn verification(
  config : CaptchaConfig,
  cache : &@cache.Cache,
  captcha_verification : String,
  client_id? : String = "",
  captcha_type? : String = "",
) -> @protocol.ResponseModel {
  let _ = config
  if captcha_verification.length() == 0 {
    return @protocol.ResponseModel::blank_error("captchaVerification")
  }
  let key = second_captcha_key(captcha_verification)
  // 原子取出并删除：并发重放只有一个请求能成功
  let stored = match cache.take(key) {
    Some(s) => s
    None => return @protocol.ResponseModel::error(@protocol.ApiCaptchaInvalid)
  }
  match @common.parse_json(stored) {
    Ok(v) => {
      let stored_client = v.field_str("clientId").unwrap_or("")
      let stored_type = v.field_str("captchaType").unwrap_or("")
      if stored_client.length() > 0 && stored_client != client_id {
        return @protocol.ResponseModel::error(@protocol.ApiCaptchaInvalid)
      }
      if captcha_type.length() > 0 &&
        stored_type.length() > 0 &&
        stored_type != captcha_type {
        return @protocol.ResponseModel::error(@protocol.ApiCaptchaInvalid)
      }
    }
    Err(_) => ()
  }
  @protocol.ResponseModel::success()
}

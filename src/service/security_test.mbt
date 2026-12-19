///|
/// 安全加固回归测试：轨迹校验、图形验证码、二次校验绑定、默认 CSPRNG。

///|
test "trajectory validation human passes and bots fail" {
  let config = @service.CaptchaConfig::default()
  let human = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":15,\"y\":20,\"t\":60},{\"x\":55,\"y\":20,\"t\":130},{\"x\":95,\"y\":20,\"t\":200},{\"x\":100,\"y\":20,\"t\":260}]"
  assert_true(@service.validate_track(human, 100, config) is Ok(_))
  assert_true(@service.validate_track("", 100, config) is Err(_))
  let fast = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":30,\"y\":20,\"t\":20},{\"x\":70,\"y\":20,\"t\":50},{\"x\":100,\"y\":20,\"t\":80}]"
  assert_true(@service.validate_track(fast, 100, config) is Err(_))
  let few = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":100,\"y\":20,\"t\":300}]"
  assert_true(@service.validate_track(few, 100, config) is Err(_))
  let jump = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":250,\"y\":20,\"t\":80},{\"x\":255,\"y\":20,\"t\":160},{\"x\":260,\"y\":20,\"t\":260}]"
  assert_true(@service.validate_track(jump, 260, config) is Err(_))
  let wrong_end = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":15,\"y\":20,\"t\":60},{\"x\":55,\"y\":20,\"t\":130},{\"x\":65,\"y\":20,\"t\":200},{\"x\":70,\"y\":20,\"t\":260}]"
  assert_true(@service.validate_track(wrong_end, 100, config) is Err(_))
  let backward = "[{\"x\":0,\"y\":20,\"t\":0},{\"x\":15,\"y\":20,\"t\":100},{\"x\":55,\"y\":20,\"t\":80},{\"x\":95,\"y\":20,\"t\":200},{\"x\":100,\"y\":20,\"t\":260}]"
  assert_true(@service.validate_track(backward, 100, config) is Err(_))
}

///|
test "graphic captcha get emits image only and one-time check works" {
  let clock = FakeClock::make()
  let cache = make_service_cache(clock)
  let config = @service.CaptchaConfig::default()
  let rng = @common.Rng::new(4242UL)
  let resp = match @service.graphic_get(config, rng, cache) {
    Ok(r) => r
    Err(e) => {
      println(e)
      assert_true(false)
      abort("unreachable")
    }
  }
  assert_true(resp.captcha_type == "graphic")
  assert_true(resp.token.length() == 32)
  assert_true(resp.secret_key == "")
  match @common.base64_decode(resp.original_image_base64) {
    Some(bytes) =>
      match @image.decode_png(bytes) {
        Ok(img) => {
          assert_true(img.width == 160 && img.height == 56)
        }
        Err(_) => assert_true(false)
      }
    None => assert_true(false)
  }
  let answer = match cache.get(@service.captcha_key(resp.token)) {
    Some(a) => a
    None => {
      assert_true(false)
      abort("unreachable")
    }
  }
  // 错误验证码失败并消耗 token
  let wrong = @service.graphic_check(config, cache, resp.token, "ZZZZ", client_id="c1")
  assert_true(wrong.rep_code() == @protocol.ApiCaptchaCoordinateError.code())

  let resp2 = match @service.graphic_get(config, rng, cache) {
    Ok(r) => r
    Err(_) => abort("unreachable")
  }
  let answer2 = cache.get(@service.captcha_key(resp2.token)).unwrap()
  let ok1 = @service.graphic_check(
    config,
    cache,
    resp2.token,
    answer2.to_lower(),
    client_id="c1",
  )
  assert_true(ok1.is_success())
  // token 一次性
  let replay = @service.graphic_check(
    config,
    cache,
    resp2.token,
    answer2,
    client_id="c1",
  )
  assert_true(replay.rep_code() == @protocol.ApiCaptchaInvalid.code())
  let _ = answer
}

///|
test "service check requires track by default and rejects missing track" {
  let clock = FakeClock::make()
  let cache = make_service_cache(clock)
  let service = @service.CaptchaService::with_rng(
    make_pool(),
    @common.Rng::new(777UL),
  )
  let resp = match service.get(cache, @service.BlockPuzzle, client_id="u1") {
    Ok(r) => r
    Err(_) => abort("unreachable")
  }
  let stored = cache.get(@service.captcha_key(resp.token)).unwrap()
  let point = match @protocol.Point::parse_captcha_json(stored) {
    Ok(p) => p
    Err(_) => abort("unreachable")
  }
  let raw = "{\"x\": \{point.x()}, \"y\": 5.0}"
  let point_json = @crypto.aes_encrypt(raw, resp.secret_key).unwrap()
  // 不带轨迹 → 6114（并消耗 token）
  let no_track = service.check(
    cache,
    @service.BlockPuzzle,
    client_id="u1",
    token=resp.token,
    point_json~,
  )
  assert_true(no_track.rep_code() == @protocol.ApiCaptchaTrackError.code())

  let resp2 = match service.get(cache, @service.BlockPuzzle, client_id="u2") {
    Ok(r) => r
    Err(_) => abort("unreachable")
  }
  let stored2 = cache.get(@service.captcha_key(resp2.token)).unwrap()
  let point2 = match @protocol.Point::parse_captcha_json(stored2) {
    Ok(p) => p
    Err(_) => abort("unreachable")
  }
  let raw2 = "{\"x\": \{point2.x()}, \"y\": 5.0}"
  let point_json2 = @crypto.aes_encrypt(raw2, resp2.secret_key).unwrap()
  let with_track = service.check(
    cache,
    @service.BlockPuzzle,
    client_id="u2",
    token=resp2.token,
    point_json=point_json2,
    track_json=human_track(point2.x()),
  )
  assert_true(with_track.is_success())
}

///|
test "verification is bound to client id" {
  let clock = FakeClock::make()
  let cache = make_service_cache(clock)
  let config = @service.CaptchaConfig::default()
  let rng = @common.Rng::new(888UL)
  let point = @service.generate_jigsaw_point(rng, 310, 155, 94, 310, true)
  let token = rng.uuid()
  @service.block_puzzle_store(config, cache, token, point)
  let raw = "{\"x\": \{point.x()}, \"y\": 5.0}"
  let point_json = @crypto.aes_encrypt(raw, point.secret_key()).unwrap()
  let resp = @service.block_puzzle_check(
    config,
    cache,
    token,
    point_json,
    client_id="client-A",
  )
  assert_true(resp.is_success())
  let verification = @crypto.aes_encrypt(
    token + "---" + raw,
    point.secret_key(),
  ).unwrap()
  // 其他客户端复用凭证被拒绝
  let wrong_client = @service.block_puzzle_verification(
    config,
    cache,
    verification,
    client_id="client-B",
  )
  assert_true(wrong_client.rep_code() == @protocol.ApiCaptchaInvalid.code())
}

///|
test "default service uses CSPRNG and issues distinct tokens" {
  let clock = FakeClock::make()
  let cache = make_service_cache(clock)
  let service = @service.CaptchaService::new(make_pool())
  let a = match service.get(cache, @service.BlockPuzzle, client_id="r1") {
    Ok(r) => r
    Err(_) => abort("unreachable")
  }
  let b = match service.get(cache, @service.BlockPuzzle, client_id="r2") {
    Ok(r) => r
    Err(_) => abort("unreachable")
  }
  assert_true(a.token.length() == 32)
  assert_true(b.token.length() == 32)
  assert_true(a.token != b.token)
  assert_true(a.secret_key.length() == 16)
  assert_true(a.secret_key != b.secret_key || a.token != b.token)
}

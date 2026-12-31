use serde_json::Value;
pub(crate) fn instant(v: &Value) -> Option<i64> {
    let s = v.as_str()?;
    let num = |a, b| s.get(a..b)?.parse::<i64>().ok();
    let mut y = num(0, 4)?;
    let m = num(5, 7)?;
    let d = num(8, 10)?;
    let h = num(11, 13)?;
    let min = num(14, 16)?;
    let sec = num(17, 19)?;
    let tail = s.get(19..)?;
    let end = tail.find(['Z', '-', '+'])?;
    let tz = tail.get(end..)?;
    let offset = if tz == "Z" {
        0
    } else {
        let a = 19 + end;
        (num(a + 1, a + 3)? * 60 + num(a + 4, a + 6)?) * if tz.starts_with('-') { -1 } else { 1 }
    };
    let fraction = tail.get(..end)?.trim_start_matches('.');
    let mut ms = 0;
    for c in fraction.chars().chain(std::iter::repeat('0')).take(3) {
        ms = ms * 10 + c.to_digit(10)? as i64;
    }
    // 以三月为年初的公历日数，平移到 Unix 纪元。
    if m <= 2 {
        y -= 1;
    }
    let days = y * 365 + y / 4 - y / 100
        + y / 400
        + (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5
        + d
        - 719469;
    Some((((days * 24 + h) * 60 + min - offset) * 60 + sec) * 1000 + ms)
}

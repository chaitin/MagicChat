// 只接收受限的 UTF-8 静态图形，不把任意 XML 交给浏览器、Android 或 iOS。
// 不解析实体、样式表、外部图片、脚本、动画和可递归展开的 use。
pub(super) const MAX_BYTES: i64 = 256 * 1024;

pub(super) fn safe(xml: &str) -> bool {
    if xml.len() > MAX_BYTES as usize || xml.bytes().any(|b| b < 32 && !matches!(b, 9 | 10 | 13)) {
        return false;
    }
    let mut input = xml.strip_prefix('\u{feff}').unwrap_or(xml).trim_ascii();
    if let Some(rest) = input.strip_prefix("<?xml ") {
        let Some((declaration, rest)) = rest.split_once("?>") else {
            return false;
        };
        if !attributes(declaration, |k, v| match k {
            "version" => v == "1.0",
            "encoding" => v.eq_ignore_ascii_case("UTF-8"),
            "standalone" => matches!(v, "yes" | "no"),
            _ => false,
        }) {
            return false;
        }
        input = rest;
    }
    let mut stack = Vec::new();
    let mut nodes = 0;
    loop {
        input = input.trim_ascii_start();
        if input.is_empty() {
            return nodes > 0 && stack.is_empty();
        }
        if let Some(rest) = input.strip_prefix("<!--") {
            let Some((comment, tail)) = rest.split_once("-->") else {
                return false;
            };
            if comment.contains("--") || comment.ends_with('-') {
                return false;
            }
            input = tail;
            continue;
        }
        let Some((text, rest)) = input.split_once('<') else {
            return false;
        };
        if !text.is_empty()
            && (!matches!(stack.last(), Some(&("title" | "desc" | "text" | "tspan")))
                || text.contains(['&', '>']))
        {
            return false;
        }
        let Some((tag, tail)) = rest.split_once('>') else {
            return false;
        };
        input = tail;
        if let Some(end) = tag.strip_prefix('/') {
            if stack.pop() != Some(end.trim_ascii_end()) {
                return false;
            }
            continue;
        }
        let body = tag.strip_suffix('/').unwrap_or(tag);
        let (name, attrs) = body
            .split_once(|c: char| c.is_ascii_whitespace())
            .unwrap_or((body, ""));
        if stack.is_empty() {
            if nodes != 0 || name != "svg" {
                return false;
            }
        } else if !matches!(
            name,
            "g" | "defs"
                | "path"
                | "rect"
                | "circle"
                | "ellipse"
                | "line"
                | "polyline"
                | "polygon"
                | "linearGradient"
                | "radialGradient"
                | "stop"
                | "clipPath"
                | "mask"
                | "title"
                | "desc"
                | "text"
                | "tspan"
        ) {
            return false;
        }
        nodes += 1;
        if nodes > 2048 || stack.len() >= 32 {
            return false;
        }
        // 禁止遮罩、裁剪路径和渐变互相引用。
        let can_reference = !stack
            .iter()
            .copied()
            .chain([name])
            .any(|s| matches!(s, "mask" | "clipPath" | "linearGradient" | "radialGradient"));
        if !attributes(attrs, |k, v| attribute(k, v, can_reference)) {
            return false;
        }
        if !tag.ends_with('/') {
            stack.push(name)
        }
    }
}

fn attributes(mut s: &str, allow: impl Fn(&str, &str) -> bool) -> bool {
    let mut keys = Vec::new();
    loop {
        s = s.trim_ascii_start();
        if s.is_empty() {
            return true;
        }
        let Some((key, rest)) = s.split_once('=') else {
            return false;
        };
        let key = key.trim_ascii_end();
        if keys.len() >= 64 || keys.contains(&key) {
            return false;
        }
        keys.push(key);
        let rest = rest.trim_ascii_start();
        let Some(quote @ ('\'' | '"')) = rest.chars().next() else {
            return false;
        };
        let Some((value, tail)) = rest[1..].split_once(quote) else {
            return false;
        };
        if !tail.is_empty() && !tail.starts_with(|c: char| c.is_ascii_whitespace())
            || !allow(key, value)
        {
            return false;
        }
        s = tail;
    }
}

fn attribute(key: &str, value: &str, can_reference: bool) -> bool {
    match key {
        "xmlns" => return value == "http://www.w3.org/2000/svg",
        "xmlns:xlink" => return value == "http://www.w3.org/1999/xlink",
        "xml:space" => return matches!(value, "preserve" | "default"),
        "style" => {
            return value.split(';').all(|item| {
                item.trim().is_empty()
                    || item
                        .split_once(':')
                        .is_some_and(|(prop, v)| presentation(prop.trim(), v.trim(), can_reference))
            })
        }
        "viewBox" => {
            let mut values = value
                .split(|c: char| c.is_ascii_whitespace() || c == ',')
                .filter(|n| !n.is_empty());
            return (0..4).all(|index| {
                values
                    .next()
                    .and_then(|n| n.parse::<f64>().ok())
                    .is_some_and(|n| n.abs() <= 65536.0 && (index < 2 || n > 0.0))
            }) && values.next().is_none();
        }
        "width" | "height" => {
            let n = value
                .strip_suffix("px")
                .or_else(|| value.strip_suffix('%'))
                .unwrap_or(value);
            return n.parse::<f64>().is_ok_and(|v| (0.0..=4096.0).contains(&v));
        }
        "id"
        | "class"
        | "version"
        | "preserveAspectRatio"
        | "transform"
        | "d"
        | "points"
        | "x"
        | "y"
        | "x1"
        | "y1"
        | "x2"
        | "y2"
        | "dx"
        | "dy"
        | "cx"
        | "cy"
        | "r"
        | "rx"
        | "ry"
        | "fx"
        | "fy"
        | "gradientUnits"
        | "gradientTransform"
        | "spreadMethod"
        | "offset"
        | "clipPathUnits"
        | "maskUnits"
        | "maskContentUnits"
        | "role"
        | "aria-hidden"
        | "aria-labelledby"
        | "focusable" => (),
        _ => return presentation(key, value, can_reference),
    }
    simple(value, can_reference)
}

// 背景只允许纯色，不复用 fill 等属性支持的 url(#id) 引用。
fn solid_color(value: &str) -> bool {
    if let Some(hex) = value.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|c| c.is_ascii_hexdigit());
    }
    let Some((name, args)) = value.strip_suffix(')').and_then(|s| s.split_once('(')) else {
        return false;
    };
    let count = match name {
        "rgb" => 3,
        "rgba" => 4,
        _ => return false,
    };
    let mut parts = args.split(',').map(str::trim_ascii);
    for i in 0..count {
        let Some(part) = parts.next() else {
            return false;
        };
        let max = if i == 3 { 1.0 } else { 255.0 };
        if !part.bytes().all(|c| c.is_ascii_digit() || c == b'.')
            || !part.parse::<f64>().is_ok_and(|n| (0.0..=max).contains(&n))
        {
            return false;
        }
    }
    parts.next().is_none()
}

fn presentation(key: &str, value: &str, can_reference: bool) -> bool {
    if key == "background-color" {
        return solid_color(value.trim_ascii());
    }
    matches!(
        key,
        "fill"
            | "fill-opacity"
            | "fill-rule"
            | "stroke"
            | "stroke-width"
            | "stroke-linecap"
            | "stroke-linejoin"
            | "stroke-opacity"
            | "stroke-dasharray"
            | "stroke-dashoffset"
            | "stroke-miterlimit"
            | "opacity"
            | "color"
            | "stop-color"
            | "stop-opacity"
            | "clip-path"
            | "clip-rule"
            | "mask"
            | "font-size"
            | "font-family"
            | "font-weight"
            | "text-anchor"
            | "dominant-baseline"
            | "visibility"
            | "display"
            | "shape-rendering"
            | "vector-effect"
    ) && simple(value, can_reference)
}

fn simple(value: &str, can_reference: bool) -> bool {
    // 不允许 CSS 转义、注释、实体或任意地址；仅接受同文档的片段引用。
    if let Some(id) = value
        .strip_prefix("url(#")
        .and_then(|s| s.strip_suffix(')'))
    {
        return can_reference
            && !id.is_empty()
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c));
    }
    value
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || c.is_ascii_whitespace() || b"-+._#%,()".contains(&c))
        && !value
            .as_bytes()
            .windows(3)
            .any(|w| w.eq_ignore_ascii_case(b"url"))
}

#[test]
fn avatar_background_is_a_color_not_a_resource() {
    let accepted = |color: &str| {
        safe(&format!("<svg width='64' height='64' style='background-color:{color};'><g style='fill:rgba(12,34,56,1);stroke-width:0.32;'><rect width='8' height='8'/></g></svg>"))
    };
    for color in [
        "rgba(240,240,240,1)",
        "rgba(1, 2, 3, .5)",
        "rgb(0, 255, 5)",
        "#abc",
        "#08F4",
        "#CDF3DF",
        "#07C160ff",
    ] {
        assert!(accepted(color), "{color}");
    }
    for color in [
        "url(#paint)",
        "url(https://example.test/a)",
        "var(--color)",
        "#ggg",
        "rgb(1,2)",
        "rgb(256,2,3)",
        "rgba(1,2,3,2)",
        "rgba(0,0,0,NaN)",
        "#fff; background-image:url(x)",
        "#fff;fill:url(external)",
    ] {
        assert!(!accepted(color), "{color}");
    }
}

#[test]
fn static_avatar_only() {
    assert!(safe("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path d='M1 2h5' style='fill:#fff;stroke:none'/></svg>"));
    for invalid in [
        "<html><svg/></html>",
        "<svg/><svg/>",
        "<svg onload='bad()'/>",
        "<svg><g></svg>",
        "<svg><style>@import 'external';</style></svg>",
        "<svg><foreignObject/></svg>",
        "<svg><path style='fill:URL(external)'/></svg>",
        "<svg><path fill='u&#114;l(external)'/></svg>",
        "<svg><g id='a'><use href='#a'/></g></svg>",
        "<svg><mask id='a'><path mask='url(#a)'/></mask></svg>",
        "<svg><animate attributeName='href'/></svg>",
        "<!DOCTYPE svg><svg/>",
        "<?xml-stylesheet href='x'?><svg/>",
        "<svg width='1000000' height='1000000'/>",
        "<svg viewBox='0 0 inf 20'/>",
    ] {
        assert!(!safe(invalid), "{invalid}");
    }
    assert!(!safe(&format!(
        "<svg>{}{}</svg>",
        "<g>".repeat(33),
        "</g>".repeat(33)
    )));
    assert!(!safe(&format!("<svg>{}</svg>", "<rect/>".repeat(2048))));
}

"""Render the small Markdown subset emitted by the local RTC reports."""

import html
import re
from urllib.parse import urlsplit


def inline(source):
    def replace(match):
        code, image_label, image_url, label, url = match.groups()
        if code is not None:
            return f"<code>{html.escape(code)}</code>"
        target = image_url if image_label is not None else url
        if urlsplit(target).scheme or target.startswith("//"):
            return html.escape(match.group())
        # Detail links should open their rendered HTML report.
        if image_label is None and target.endswith("report.md"):
            target = target[:-3] + ".html"
        target = html.escape(target, quote=True)
        if image_label is not None:
            return f'<figure><img src="{target}" alt="{html.escape(image_label, quote=True)}" loading="lazy"></figure>'
        return f'<a href="{target}">{html.escape(label)}</a>'

    pattern = r"`([^`]+)`|!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)"
    parts = []
    position = 0
    for match in re.finditer(pattern, source):
        parts.extend([html.escape(source[position : match.start()]), replace(match)])
        position = match.end()
    parts.append(html.escape(source[position:]))
    return "".join(parts)


def report_html(markdown, title):
    lines = markdown.splitlines()
    blocks = []
    index = 0
    status = {
        "pass": ("ok", "通过"),
        "fail": ("bad", "失败"),
        "below_target": ("bad", "未达标"),
        "invalid_environment": ("warn", "环境无效"),
        "incomplete": ("warn", "未完成"),
        "interrupted": ("warn", "已中断"),
    }

    def cell(value):
        # Status cells can contain parallel checks separated by a slash.
        pieces = [piece for piece in value.split(" / ") if piece not in {"unsupported", "未采集", "—", ""}]
        return " / ".join(
            f'<span class="badge {status[piece][0]}">{status[piece][1]}</span>'
            if piece in status
            else inline(piece)
            for piece in pieces
        )

    while index < len(lines):
        line = lines[index].strip()
        if not line:
            index += 1
            continue
        if (
            line.startswith("|")
            and index + 1 < len(lines)
            and re.fullmatch(r"[|\s:\-]+", lines[index + 1])
        ):
            headings = [value.strip() for value in line.strip("|").split("|")]
            values_rows = []
            index += 2
            while index < len(lines) and lines[index].strip().startswith("|"):
                # Remove exactly one boundary pipe so empty trailing cells stay
                # aligned with their headers.
                values = [value.strip() for value in lines[index].strip()[1:-1].split("|")]
                values += [""] * max(0, len(headings)-len(values))
                values = ["" if value in {"unsupported", "未采集", "—"} else value for value in values]
                if any(values[1:]):
                    values_rows.append(values)
                index += 1
            columns = [column for column in range(len(headings)) if column == 0 or any(row[column] for row in values_rows)]
            if not values_rows:
                continue
            blocks.append(
                '<div class="table-wrap" tabindex="0" role="region" aria-label="压测数据表"><table><thead><tr>'
                + "".join(
                    f'<th scope="col">{inline(headings[column])}</th>'
                    for column in columns
                )
                + "</tr></thead><tbody>"
                + "".join("<tr>"+"".join(f"<td>{cell(row[column])}</td>" for column in columns)+"</tr>" for row in values_rows)
                + "</tbody></table></div>"
            )
            continue
        if line.startswith("#"):
            heading = re.match(r"^(#{1,6})\s+(.+)$", line)
            if heading:
                level = len(heading[1])
                blocks.append(f"<h{level}>{inline(heading[2])}</h{level}>")
            else:
                blocks.append(f"<p>{inline(line)}</p>")
        elif line.startswith("- "):
            items = []
            while index < len(lines) and lines[index].startswith("- "):
                items.append(f"<li>{inline(lines[index][2:])}</li>")
                index += 1
            blocks.append("<ul>" + "".join(items) + "</ul>")
            continue
        elif line.startswith("!["):
            blocks.append(inline(line))
        else:
            blocks.append(f"<p>{inline(line)}</p>")
        index += 1
    styles = """
    :root{color-scheme:light;font-family:system-ui,-apple-system,"PingFang SC",sans-serif;color:#243247;background:#f4f6fa}
    *{box-sizing:border-box}body{margin:0;padding:32px 24px}main{max-width:1600px;margin:auto;background:#fff;padding:32px;border:1px solid #dfe5ed;border-radius:12px}
    h1{font-size:28px;margin:0 0 24px}p,li{line-height:1.85}p{max-width:1100px;color:#526074}a{color:#175caa;text-underline-offset:3px}
    .table-wrap{overflow:auto;margin:28px 0;border:1px solid #dce3ed;border-radius:8px;max-height:76vh}
    table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
    th,td{padding:12px 14px;text-align:left;vertical-align:middle;border-bottom:1px solid #e6ebf2;white-space:nowrap}
    th{position:sticky;top:0;background:#eaf0f8;color:#33465e;z-index:1;font-weight:650}tbody tr:nth-child(even){background:#f8fafc}tbody tr:hover{background:#edf4ff}tbody tr:last-child td{border-bottom:0}
    .badge{display:inline-block;padding:3px 8px;border-radius:5px;font-size:12px;font-weight:600}.ok{background:#e1f3e8;color:#17663b}.bad{background:#fce7e7;color:#a32b2b}.warn{background:#fff1d5;color:#865912}.muted{background:#edf0f4;color:#5d6979}
    code{background:#edf1f6;padding:2px 5px;border-radius:4px;overflow-wrap:anywhere}figure{margin:32px 0}img{display:block;width:100%;height:auto}
    @media(max-width:700px){body{padding:12px}main{padding:18px}h1{font-size:23px}th,td{padding:10px}}
    @media print{body,main{padding:0;border:0;background:white}.table-wrap{max-height:none;overflow:visible}table{font-size:9px}th,td{padding:5px;white-space:normal}th{position:static}}
    """
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
        + html.escape(title)
        + "</title><style>"
        + styles
        + "</style></head><body><main>"
        + "\n".join(blocks)
        + "</main></body></html>"
    )

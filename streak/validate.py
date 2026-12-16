"""Independent release checks for locally generated SVG. Never feed it a remote asset."""
import json
import sys
import xml.etree.ElementTree as ET


def require(ok, detail):
    if not ok:
        print("Invalid SVG " + detail)
        sys.exit(1)


def check(data):
    svg, metrics, tier = data["svg"], data["metrics"], data["tier"]
    color, current = tier["color"], metrics["current"]
    require(len(svg.encode()) < 20 * 1024 and "<!" not in svg and "<?" not in svg, "declarations or size")
    root = ET.fromstring(svg)
    ns = "{http://www.w3.org/2000/svg}"
    tags = {"svg", "title", "desc", "defs", "clipPath", "rect", "circle", "text", "path", "g"}
    ids = {}
    for node in root.iter():
        require(node.tag in {ns + tag for tag in tags}, "unexpected tag")
        for key, value in node.attrib.items():
            require(not key.lower().startswith("on") and "href" not in key.lower(), "active content")
            if "url(" in value.lower():
                require((key, value) == ("clip-path", "url(#track)"), "unexpected URL")
            if key == "style":
                require(value == "font-variant-numeric:tabular-nums", "style")
        if "id" in node.attrib:
            key = node.attrib["id"]
            require(key not in ids, "duplicate ID")
            ids[key] = node

    def attrs(key, **expected):
        require(all(ids[key].get(k.replace("_", "-")) == str(v) for k, v in expected.items()), key)

    require(root.tag == ns + "svg" and root.get("viewBox") == "0 0 640 252" and
            root.get("width") == "640" and root.get("height") == "252" and
            root.get("role") == "img" and root.get("aria-labelledby") == "title desc" and
            root.get("data-generator") == "streak-tiers-v1", "SVG root")
    require(ids["title"].text and ids["desc"].text, "accessibility")
    attrs("panel", width=640, height=252, rx=12, fill="#0D1117")
    attrs("separators", d="M186 50V192M454 50V192", stroke="#30363D")
    attrs("ring", cx=320, cy=77, r=45, stroke_width=4, stroke=color)
    attrs("flame", **({"fill": color} if current else {"fill": "none", "stroke": color}))
    attrs("current-label", x=320, y=148, fill=color)
    attrs("tier", x=320, y=171)
    attrs("caption", x=320, y=219, fill="#C9D1D9")
    labels = {"total-label": "Total Contributions", "current-label": "Current Streak",
              "longest-label": "Longest Streak", "tier": tier["name"], "caption": data["caption"]}
    for key, text in labels.items():
        require(ids[key].text == text, key + " text")
    for key, x in (("total", 93), ("current", 320), ("longest", 547)):
        n = metrics[key]
        center = key == "current"
        require(ids[key].text == f"{n:,}" and root.get("data-" + key) == str(n), key + " count")
        attrs(key, x=x, y=89 if center else 112, fill=color if center else "#FFFFFF")
        size = 34 if n < 1000 else 26 if n < 10000 else 21
        attrs(key, font_size=size if center else 28)
        if n >= (100000 if center else 100000000):
            attrs(key, textLength=76 if center else 156, lengthAdjust="spacingAndGlyphs")
    attrs("bar", x=208, y=187, width=224, height=6, rx=3, fill="#30363D")
    require(ids["track"][0].attrib == {k: ids["bar"].get(k) for k in ("x", "y", "width", "height", "rx")}, "clip")
    ratio = data["ratio"]
    if ratio == 0:
        require("progress" not in ids, "unexpected fill")
    else:
        attrs("progress", x=208, y=187, height=6, fill=color, clip_path="url(#track)")
        width = float(ids["progress"].get("width"))
        require(abs(width - 224 * ratio) <= 0.000501 and 0 < width <= 224 and
                (width == 224) == (current >= 730), "progress geometry")


try:
    check(json.load(sys.stdin))
except (ET.ParseError, KeyError, IndexError, TypeError, ValueError):
    print("Invalid SVG structure or XML")
    sys.exit(1)

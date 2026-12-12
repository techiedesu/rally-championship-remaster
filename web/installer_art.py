from pathlib import Path
import struct

from PIL import Image


def glyphs(path):
    with Image.open(path) as sheet:
        width, height = sheet.size
        palette = sheet.getpalette()
        pixels = bytearray(sheet.tobytes())
    background = pixels[0]
    result = []
    for first in range(width * height):
        if pixels[first] == background:
            continue
        queue = [first]
        left = right = first % width
        top = bottom = first // width
        points = []
        while queue:
            i = queue.pop()
            color = pixels[i]
            if color == background:
                continue
            pixels[i] = background
            x, y = i % width, i // width
            left, right, top, bottom = min(left, x), max(right, x), min(top, y), max(bottom, y)
            rgb = palette[color * 3 : color * 3 + 3]
            if rgb != [255, 0, 255]:
                points.append((x, y, max(rgb)))
            if x:
                queue.append(i - 1)
            if x + 1 < width:
                queue.append(i + 1)
            if y:
                queue.append(i - width)
            if y + 1 < height:
                queue.append(i + width)
        glyph = Image.new("L", (right - left + 1, bottom - top + 1))
        for x, y, color in points:
            glyph.putpixel((x - left, y - top), color)
        box = glyph.getbbox()
        result.append((glyph.crop(box) if box else glyph, box[1] if box else 0))
    if len(result) != 224:
        raise ValueError(f"Expected 224 glyphs in {path}, got {len(result)}")
    return result


def text(font, chars, color):
    letters = [font[b - 32] for b in chars.encode("cp1251")]
    height = max(mask.height + y for mask, y in letters)
    width = sum(mask.width + 1 for mask, _ in letters) - 1
    line = Image.new("RGBA", (width, height))
    x = 0
    for mask, y in letters:
        line.paste(color, (x, y, x + mask.width, y + mask.height), mask)
        x += mask.width + 1
    return line


def stamp(sheet, line, x, y, width=None, align="center"):
    if width and line.width != width:
        line = line.resize((width, round(line.height * width / line.width)), Image.Resampling.NEAREST)
    if align == "center":
        x -= line.width // 2
    elif align == "right":
        x -= line.width
    sheet.alpha_composite(line, (x, y))


def read_bar(gfx):
    bun = (gfx / "INSTALL.BUN").read_bytes()
    palette = (gfx / "INSTALL.PAL").read_bytes()
    table_size, pos = struct.unpack_from("<II", bun)
    if table_size != 8 or len(palette) != 768:
        raise ValueError("Unexpected installer sprite table or palette")
    _, _, width, height = struct.unpack_from("4B", bun, pos)
    result = Image.new("RGB", (width, height))
    pos += 4
    for y in range(height):
        x = 0
        while bun[pos]:
            count, skip = bun[pos : pos + 2]
            pos += 2
            x += skip
            if x + count > width:
                raise ValueError("Installer sprite run exceeds row")
            for index in bun[pos : pos + count]:
                result.putpixel((x, y), tuple(palette[index * 3 : index * 3 + 3]))
                x += 1
            pos += count
        pos += 1
    if pos != len(bun):
        raise ValueError("Unexpected bytes after installer sprite")
    return result


def package_installer(site, disc):
    data = Path(disc) / "FILES/D"
    medium = glyphs(data / "FNT/FNT21_00.PCX")
    small = glyphs(data / "FNT/FNT13_00.PCX")
    white, yellow = (255, 255, 255), (255, 245, 68)
    with Image.open(data / "GFX/BACKDROP.PCX") as original:
        frame = original.convert("RGBA")
    if frame.size != (800, 600):
        raise ValueError("Expected an 800×600 original installer background")
    stamp(frame, text(medium, "ЧЕМПИОНАТ РАЛЛИ", white), 792, 51, 253, "right")
    stamp(frame, text(small, "http://www.rallychampionship.co.uk/", white), 6, 587, 230, "left")
    stamp(frame, text(small, "Copyright © Magnetic Fields (Software Design) Ltd, 1999. All Rights Reserved.", white), 794, 587, 522, "right")
    backdrop = frame.convert("RGB")
    backdrop.save(site / "installer-backdrop.webp", lossless=True)
    backdrop.crop((0, 88, 800, 575)).save(site / "installer-portrait.webp", lossless=True)
    backdrop.crop((0, 0, 1, 600)).save(site / "installer-left.png")
    backdrop.crop((799, 0, 800, 600)).save(site / "installer-right.png")
    logo_source = backdrop.crop((5, 0, 186, 55))
    logo = Image.new("RGBA", logo_source.size)
    for y in range(logo.height):
        for x in range(logo.width):
            red, green, blue = logo_source.getpixel((x, y))
            white = min(red, green, blue)
            alpha = max(0, min(255, (white - 150) * 3 - (max(red, green, blue) - white) * 2))
            logo.putpixel((x, y), (255, 255, 255, alpha))
    logo.save(site / "installer-logo.png")
    for name, line, color in (
        ("copy", "файлы копируются...", white),
        ("installed", "установлено", yellow),
        ("ready", "установка завершена", white),
    ):
        text(medium, line, color).save(site / f"installer-{name}.png")
    read_bar(data / "GFX").save(site / "installer-bar.png")
    text(medium, "нажмите ENTER", yellow).save(site / "installer-enter.png")
    text(medium, "коснитесь экрана", yellow).save(site / "installer-tap.png")

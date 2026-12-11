import struct
import sys
from pathlib import Path


def extract(data):
    def u16(p):
        return struct.unpack_from('<H', data, p)[0]

    def u32(p):
        return struct.unpack_from('<I', data, p)[0]

    pe = u32(60)
    if data[:2] != b'MZ' or data[pe:pe + 4] != b'PE\0\0':
        raise ValueError('not a Windows PE executable')
    opt = pe + 24
    dirs = {0x10B: 96, 0x20B: 112}[u16(opt)]
    sections = opt + u16(pe + 20)
    entries = [struct.unpack_from('<III', data, sections + i * 40 + 12)
               for i in range(u16(pe + 6))]

    def offset(rva, size=1):
        for start, length, base in entries:
            if start <= rva and rva + size <= start + length:
                p = base + rva - start
                if p + size <= len(data):
                    return p
        raise ValueError('resource outside the PE sections')

    root = offset(u32(opt + dirs + 16))

    def directory(rel):
        p = root + rel
        for i in range(u16(p + 12) + u16(p + 14)):
            yield struct.unpack_from('<II', data, p + 16 + 8 * i)

    def payload(directory_ref, preferred_language=None):
        languages = dict(directory(directory_ref & 0x7FFFFFFF))
        ref = languages.get(preferred_language, next(iter(languages.values())))
        rva, size = struct.unpack_from('<II', data, root + ref)
        start = offset(rva, size)
        return data[start:start + size]

    types = dict(directory(0))
    groups = directory(types[14] & 0x7FFFFFFF)
    _, group_ref = next(groups)
    language, _ = next(directory(group_ref & 0x7FFFFFFF))
    group = payload(group_ref, language)
    images = dict(directory(types[3] & 0x7FFFFFFF))
    reserved, kind, count = struct.unpack_from('<HHH', group)
    if reserved or kind != 1 or not count:
        raise ValueError('invalid icon group')
    table = bytearray(group[:6])
    blobs = []
    start = 6 + 16 * count
    for i in range(count):
        p = 6 + 14 * i
        icon_id = struct.unpack_from('<H', group, p + 12)[0]
        blob = payload(images[icon_id], language)
        table += group[p:p + 8] + struct.pack('<II', len(blob), start)
        blobs.append(blob)
        start += len(blob)
    return b''.join([table, *blobs])


if __name__ == '__main__':
    source, destination = map(Path, sys.argv[1:])
    try:
        icon = extract(source.read_bytes())
    except (ValueError, KeyError, StopIteration, struct.error) as error:
        sys.exit(f'{source}: cannot extract a Windows icon ({error})')
    if destination.suffix.lower() == '.png':
        from io import BytesIO
        try:
            from PIL import Image
        except ModuleNotFoundError:
            sys.exit('PNG output requires Pillow (python -m pip install Pillow)')
        with Image.open(BytesIO(icon)) as image:
            image.save(destination, format='PNG')
    else:
        destination.write_bytes(icon)

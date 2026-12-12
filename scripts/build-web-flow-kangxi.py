"""Restore the original web typeface over the verified traditional corpus."""
import io
import json
from pathlib import Path
import runpy
import sys

import fontTools
from fontTools.ttLib import TTFont

tc = runpy.run_path(str(Path(__file__).with_name('build-web-flow-tc-fonts.py')))
sha, encode, root = tc['sha'], tc['encoded'], tc['ROOT']
assets = root / 'public/flow-assets'
archive = assets / 'v-2e2027423af09dd440a3'
family = 'RunZhiJiaKangXiZidian'
source_hash = '8ad47e81f84bfc2d4c2f82bc15d1de95da5ffe281ca147fceb2abd4370217062'


def verified(path, digest):
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError(f'Unexpected input digest for {path}')
    return data


def kangxi_source(path):
    # Only the six traditional outlines reviewed in flow-fonts/NOTICE.txt.
    # Never transliterate the text or change the reader's selection offsets.
    original = verified(path, source_hash)
    buffer = io.BytesIO()
    with TTFont(io.BytesIO(original), recalcTimestamp=False) as font:
        cmap = font.getBestCmap()
        for table in font['cmap'].tables:
            if table.isUnicode():
                for target, source in zip('靜劇謂慮樂終', '静剧谓虑乐终'):
                    table.cmap.setdefault(ord(target), cmap[ord(source)])
        font.save(buffer)
    return buffer


def build(path):
    previous = json.loads(verified(archive / 'manifest.json',
        'b0d126c6df848817c77ed6c80908157334471945c9cc0aaaaf19264ec2e415ed'))
    source = kangxi_source(path)
    ordered = previous['baseCharacters'] + ''.join(s['characters'] for s in previous['shards'])
    primary = tc['real_coverage'](source, ordered)
    files = {}
    base, shards = [], []

    def add_face(key, name, characters, target, data):
        if not characters:
            return
        digest = sha(data)
        ident = f'{key}-{digest[:20]}'
        file = ident + '.woff'
        files[file] = data
        asset = dict(id=ident, file=file, bytes=len(data), sha256=digest, characters=characters)
        if target is base:
            asset['family'] = name
        target.append(asset)

    # Leave the least frequent primary glyphs to the first on-demand shard.
    initial = ''.join(c for c in previous['baseCharacters'] if c in primary)[:144]
    rest = ''.join(c for c in ordered if c in primary and c not in initial)
    add_face('kangxi', family, initial, base, tc['make_woff'](source, family, initial))
    for i in range(0, len(rest), 512):
        chars = rest[i:i + 512]
        add_face('kangxi', family, chars, shards, tc['make_woff'](source, family, chars))

    for group, target in [('baseFonts', base), ('shards', shards)]:
        for face in previous[group]:
            chars = ''.join(c for c in face['characters'] if c not in primary)
            if not chars:
                continue
            key = face['id'].rsplit('-', 1)[0]
            name = tc['SOURCES'][key][0]
            data = verified(archive / face['file'], face['sha256'])
            if chars != face['characters']:
                data = tc['make_woff'](io.BytesIO(data), name, chars)
            add_face(key, name, chars, target, data)

    notice = (root / 'public/flow-fonts/NOTICE.txt').read_bytes()
    files['Kangxi-NOTICE.txt'] = notice
    for item in previous['licenses']:
        files[item['file']] = verified(archive / item['file'], item['sha256'])
    manifest = dict(schemaVersion=2, sources=[
        dict(id='kangxi', name='润植家康熙字典美化体', version='2012', sha256=source_hash),
        *previous['sources']], licenses=[
        dict(file='Kangxi-NOTICE.txt', bytes=len(notice), sha256=sha(notice)), *previous['licenses']],
        baseCharacters=''.join(f['characters'] for f in base), baseFonts=base, shards=shards, unsupported=previous['unsupported'])
    version = manifest['version'] = sha(encode(manifest))[:20]
    payload = files['manifest.json'] = encode(manifest) + b'\n'
    preload = len(payload) + sum(f['bytes'] for f in base)
    largest = max(f['bytes'] for f in base + shards)
    total = sum(map(len, files.values()))
    print(version, len(primary), 'Kangxi outlines,', len(shards), 'shards, bytes:', preload, largest, total)
    if sorted(''.join(f['characters'] for f in base + shards)) != sorted(ordered):
        raise ValueError('Coverage changed')
    if preload > tc['BASE_LIMIT'] or largest > tc['SHARD_LIMIT'] or total > tc['RELEASE_LIMIT']:
        raise ValueError('Font budget exceeded')
    dest = assets / ('v-' + version)
    dest.mkdir(exist_ok=True)
    for name, data in files.items():
        (dest / name).write_bytes(data)
    tc['INDEX'].write_bytes(encode(dict(version=version, manifestSha256=sha(payload))) + b'\n')


if __name__ == '__main__':
    if fontTools.__version__ != '4.60.0':
        raise SystemExit('Use FontTools 4.60.0')
    build(Path(sys.argv[1]))

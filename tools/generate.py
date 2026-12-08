from pathlib import Path
import json
import math
import random
import re
import subprocess
import sys
import uuid

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[1]
MODELS = ROOT / 'assets/models'
ENV = ROOT / 'assets/env'
TEX = ROOT / 'assets/textures'
MAT = ROOT / 'assets/materials'
SCENE = ROOT / 'assets/scenes/main.esscene'
BOOT = ROOT / 'assets/scenes/boot.esscene'
CLI = REPO / 'pipeline/bin/estella.mjs'
MAP = int(sys.argv[sys.argv.index('--size') + 1]) if '--size' in sys.argv else 4096
ONLY = sys.argv[sys.argv.index('--only') + 1].split(',') if '--only' in sys.argv else ['grain', 'fx', 'models', 'materials', 'anchorage', 'scene']
MODELS_ONLY = sys.argv[sys.argv.index('--models') + 1].split(',') if '--models' in sys.argv else None
HOME = dict(at=(-6000, -5760, -3500), radius=4300, air=1.022,
            sun=(0.62, -0.5, -0.6), sunColor=(1.0, 0.94, 0.86), sunPower=1.5, shineColor=(1.0, 0.72, 0.45), shinePower=0.4,
            rim=(0.45, 0.68, 1.0), rimPower=5.0, rimStrength=1.6, skyTurn=0, skyVeil=(1, 1, 1), bandTurn=40,
            ring=dict(normal=(0.34, 0.9, -0.28), outer=2.25, inner=1.28))
SUN = HOME['sun']
WARP = dict(radius=300.0, half=2600.0)
LAYERS = dict(far=0, tunnel=1, fx=2)
SHIELD = dict(at=(0, 5, 0), scale=(1.25, 1, 1),
              profile=[[0.0, -62], [15, -60], [23, -54], [26.5, -42], [27, -22], [25.5, -8], [21, 6], [17, 20], [13.5, 34], [11.5, 46], [9.5, 56], [5.5, 64], [0.0, 67]])
SHIP_COAT = (0.22, 0.24)
SHIP_DETAIL = {'texture': 'assets/textures/hull-grain.png', 'size': 1.1, 'strength': 0.1, 'bump': 0.1}


def run(*args):
    subprocess.run(['node', str(CLI), *[str(a) for a in args]], check=True, cwd=REPO)


def stamp(path, kind=None, importer=None):
    meta_path = Path(str(path) + '.meta')
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {'version': '2.0', 'type': kind, 'importer': importer or {}}
    # An asset keeps the id it was first given: what refers to it by that id goes on finding it, whatever machine this is run on.
    meta.setdefault('uuid', str(uuid.uuid5(uuid.NAMESPACE_URL, 'estella/examples/space-frigate/' + Path(path).relative_to(ROOT).as_posix())))
    if importer:
        meta['importer'] = {**meta.get('importer', {}), **importer}
    meta_path.write_text(json.dumps(meta, indent=2) + '\n')


def hash3(ix, iy, iz, seed):
    h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 362437) & 0xffffffff
    h = ((h ^ (h >> 13)) * 1274126177) & 0xffffffff
    return ((h ^ (h >> 16)) & 0xffffff) / float(0xffffff)


def vnoise(p, seed):
    i = np.floor(p).astype(np.int64)
    f = p - i
    f = f * f * (3 - 2 * f)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[..., 0] if dx else 1 - f[..., 0]) * (f[..., 1] if dy else 1 - f[..., 1]) * (f[..., 2] if dz else 1 - f[..., 2])
                out = out + w * hash3(i[..., 0] + dx, i[..., 1] + dy, i[..., 2] + dz, seed)
    return out.astype(np.float32)


def fbm(p, seed, oct=6, gain=0.5, lac=2.03, ridged=False):
    s = 0
    a = 1
    t = 0
    for o in range(oct):
        n = vnoise(p, seed + o * 17)
        if ridged:
            n = 1 - np.abs(n * 2 - 1)
        s = s + a * n
        t += a
        a *= gain
        p = p * lac + 11.3
    return s / t


def warp(p, seed, amt, freq=1.0):
    q = np.stack([fbm(p * freq + 3.1, seed, 4), fbm(p * freq + 7.7, seed + 5, 4), fbm(p * freq + 13.9, seed + 9, 4)], -1) - 0.5
    return p + q * amt


def sm(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def directions(W, H, sky):
    u = (np.arange(W) + 0.5) / W
    v = (np.arange(H) + 0.5) / H
    th = v * np.pi
    st = np.sin(th)[:, None]
    if sky:
        phi = (u * 2 - 1) * np.pi
        return np.stack([st * np.sin(phi)[None, :], np.cos(th)[:, None] * np.ones((1, W)), -st * np.cos(phi)[None, :]], -1).astype(np.float32)
    phi = u * 2 * np.pi
    return np.stack([st * np.cos(phi)[None, :], np.cos(th)[:, None] * np.ones((1, W)), st * np.sin(phi)[None, :]], -1).astype(np.float32)


def make_grain():
    n = 512
    rng = np.random.default_rng(31)
    def tile(freq, seed):
        u = (np.arange(n) + 0.5) / n
        x, y = np.meshgrid(u, u)
        def at(ox, oy):
            return fbm(np.stack([(x + ox) * freq, (y + oy) * freq, np.full_like(x, seed * 1.37)], -1).astype(np.float32), seed, 5, 0.55)
        wx, wy = sm(0, 1, x), sm(0, 1, y)
        mixed = (at(0, 0) * (1 - wx) + at(-1, 0) * wx) * (1 - wy) + (at(0, -1) * (1 - wx) + at(-1, -1) * wx) * wy
        return ((mixed - 0.5) / np.sqrt((1 - wx) ** 2 + wx ** 2) / np.sqrt((1 - wy) ** 2 + wy ** 2) + 0.5).astype(np.float32)
    cloud = tile(6, 3)
    fine = tile(40, 17)
    speck = rng.random((n, n)).astype(np.float32)
    brushed = np.cumsum(rng.normal(0, 1, (n, n)).astype(np.float32), axis=1)
    brushed = brushed - brushed.mean(axis=1, keepdims=True)
    brushed = brushed / (np.abs(brushed).max() + 1e-6)
    grey = 0.5 + (cloud - 0.5) * 0.5 + (fine - 0.5) * 0.45 + brushed * 0.05 + (speck - 0.5) * 0.08
    grey = grey - (speck > 0.9985) * 0.35
    grey = np.clip(grey, 0, 1)
    path = TEX / 'hull-grain.png'
    Image.fromarray((grey * 255).astype(np.uint8), 'L').save(path, optimize=True)
    stamp(path, 'texture', {'sRGB': False, 'maxSize': 512, 'filterMode': 'linear', 'wrapMode': 'repeat'})


def make_fx():
    n = 128
    u = (np.arange(n) + 0.5) / n * 2 - 1
    x, y = np.meshgrid(u, u)
    r = np.sqrt(x * x + y * y)
    for name, seed, ragged in (('cloud', 7, 0.55), ('flame', 23, 0.85)):
        p = np.stack([x * 2.2, y * 2.2, np.full_like(x, seed * 0.71)], -1).astype(np.float32)
        billow = fbm(warp(p, seed + 1, 0.5, 1.4), seed, 5, 0.55)
        edge = np.clip(1 - r * (1.05 + 0.3 * ragged) - (0.5 - billow) * ragged, 0, 1)
        alpha = np.clip(sm(0.0, 0.42, edge) * (0.55 + 0.45 * billow), 0, 1)
        shade = np.clip(0.72 + 0.28 * billow, 0, 1)
        rgba = np.stack([shade, shade, shade, alpha], -1)
        path = ROOT / 'assets/fx' / f'{name}.png'
        Image.fromarray((rgba * 255).astype(np.uint8), 'RGBA').save(path, optimize=True)
        stamp(path, 'texture', {'sRGB': True, 'maxSize': 128, 'filterMode': 'linear', 'wrapMode': 'clamp', 'alphaIsTransparency': True})


STROKES = {
    '2': [[(0,5),(1,6),(3,6),(4,5),(4,3.7),(0,0),(4,0)]],
    '7': [[(0,6),(4,6),(1.6,0)]],
    'K': [[(0,0),(0,6)],[(4,6),(0,2.8),(1.3,3.9),(4,0)]],
    'E': [[(4,6),(0,6),(0,0),(4,0)],[(0,3),(3,3)]],
    'S': [[(4,5),(3,6),(1,6),(0,5),(0,4),(1,3),(3,3),(4,2),(4,1),(3,0),(1,0),(0,1)]],
    'T': [[(0,6),(4,6)],[(2,6),(2,0)]],
    'R': [[(0,0),(0,6),(3,6),(4,5),(4,4),(3,3),(0,3)],[(2,3),(4,0)]],
    'L': [[(0,6),(0,0),(4,0)]],
}

def lettering(text, height, gap=0.45):
    s=height/6; out=[]; x=0.0
    for ch in text:
        if ch!=' ':
            for stroke in STROKES[ch]: out.append([(x+c*s,r*s) for (c,r) in stroke])
        x+=4*s+gap*height
    return out, x-gap*height

HULL_SECTIONS = [(-44,9,5.5,2.2,0),(-30,10.5,6,2.5,0),(-8,10,5.5,2.5,0),(6,7.5,4.5,2.0,-0.3),(20,6,3.6,1.6,-0.6),(34,4.2,2.6,1.2,-1.0),(45,2.9,1.8,0.8,-1.3)]
TURRETS = [('A',0,27,1),('B',0,13,1),('P',6.6,-12,1),('S',-6.6,-12,1),('V',0,10,-1)]
TURRET_SEAT = 0.8
JETS = [('BowPort', (4.0, -1.05, 36), (1, 0, 0)), ('BowStarboard', (-4.0, -1.05, 36), (-1, 0, 0)), ('BowUp', (0, 1.45, 36), (0, 1, 0)), ('BowDown', (0, -3.55, 36), (0, -1, 0)),
        ('SternPort', (20.7, -1, -40), (1, 0, 0)), ('SternStarboard', (-20.7, -1, -40), (-1, 0, 0)), ('SternUp', (0, 5.75, -40.5), (0, 1, 0)), ('SternDown', (0, -5.75, -40.5), (0, -1, 0)),
        ('PortUp', (17, 2.4, -28), (0, 1, 0)), ('PortDown', (17, -4.4, -28), (0, -1, 0)), ('StarboardUp', (-17, 2.4, -28), (0, 1, 0)), ('StarboardDown', (-17, -4.4, -28), (0, -1, 0))]
TURRET_SCALE = 1.25
TRUNNION = (0, 0.95, 1.7)
MUZZLE = 5.75
SHELLS = 24
RAIDERS = 3
FOE_BOLTS = 18
PARKED = (0, -90000, 0)
IMPACTS = 4


def mount_height(x, z, side):
    for a, b in zip(HULL_SECTIONS, HULL_SECTIONS[1:]):
        if a[0] <= z <= b[0]:
            t = (z - a[0]) / (b[0] - a[0])
            _, w, h, c, y = [a[i] + (b[i] - a[i]) * t for i in range(5)]
            return y + side * h if abs(x) < w - c else y + side * (h - c * 0.5)
    raise ValueError(f'no hull at z {z}')


def aim_y(way):
    x, y, z = way
    if y > 0.999:
        return None
    if y < -0.999:
        return {'x': 1, 'y': 0, 'z': 0, 'w': 0}
    l, half = math.hypot(z, x), math.acos(y) / 2
    return {'x': z / l * math.sin(half), 'y': 0, 'z': -x / l * math.sin(half), 'w': math.cos(half)}


def emitter(**over):
    base = {'enabled': True, 'looping': True, 'playOnStart': True, 'simulationSpace': 0, 'rate': 0, 'burstCount': 0, 'duration': 1000, 'shape': 4, 'shapeRadius': 0.3,
            'speedMin': 0, 'speedMax': 1, 'gravity': {'x': 0, 'y': 0, 'z': 0}, 'damping': 0, 'rotationMin': 0, 'rotationMax': 360, 'angularVelocityMin': -40, 'angularVelocityMax': 40,
            'startColor': {'r': 1, 'g': 1, 'b': 1, 'a': 1}, 'endColor': {'r': 1, 'g': 1, 'b': 1, 'a': 0}, 'blendMode': 1, 'texture': 'assets/fx/cloud.png',
            'lifetimeMin': 0.3, 'lifetimeMax': 0.6, 'maxParticles': 200, 'startSizeMin': 1, 'startSizeMax': 1, 'endSizeMin': 1, 'endSizeMax': 1, 'renderMode': 0, 'intensity': 1, 'collisionEnabled': False,
            'material': 'assets/materials/particle-soft.esmaterial', 'layer': LAYERS['fx']}
    return {'type': 'ParticleEmitter', 'data': {**base, **over}}


GAS = dict(shape=3, shapeAngle=30, shapeRadius=0.22, speedMin=20, speedMax=42, damping=2.4, lifetimeMin=0.28, lifetimeMax=0.75, maxParticles=260,
           startSizeMin=0.5, startSizeMax=0.9, endSizeMin=3.2, endSizeMax=5.6, intensity=1.1, noiseStrength=5, noiseFrequency=0.35, noiseScrollSpeed=1.5,
           colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 1, 'b': 1, 'a': 0.95}}, {'t': 0.25, 'color': {'r': 0.86, 'g': 0.92, 'b': 1, 'a': 0.55}},
                                    {'t': 0.7, 'color': {'r': 0.7, 'g': 0.8, 'b': 0.95, 'a': 0.2}}, {'t': 1, 'color': {'r': 0.6, 'g': 0.7, 'b': 0.9, 'a': 0}}]})
SPARKS = dict(material='assets/materials/particle-hard.esmaterial', shape=4, shapeRadius=0.3, speedMin=30, speedMax=170, damping=2.4, lifetimeMin=0.12, lifetimeMax=0.55, maxParticles=900, texture='assets/fx/spark.esimage',
              startSizeMin=0.1, startSizeMax=0.26, endSizeMin=0.03, endSizeMax=0.08, renderMode=1, velocityScale=0.012, lengthScale=5, intensity=6, rotationMax=0, angularVelocityMin=0, angularVelocityMax=0,
              colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 0.95, 'b': 0.8, 'a': 1}}, {'t': 0.3, 'color': {'r': 1, 'g': 0.62, 'b': 0.2, 'a': 1}},
                                       {'t': 0.75, 'color': {'r': 1, 'g': 0.28, 'b': 0.06, 'a': 0.8}}, {'t': 1, 'color': {'r': 0.5, 'g': 0.06, 'b': 0, 'a': 0}}]})
MUZZLE_FIRE = dict(material='assets/materials/particle-fire.esmaterial', texture='assets/fx/flame.png', shape=3, shapeAngle=11, shapeRadius=0.2, speedMin=50, speedMax=260, damping=7, lifetimeMin=0.1, lifetimeMax=0.38, maxParticles=900,
                   startSizeMin=0.9, startSizeMax=1.9, endSizeMin=4, endSizeMax=9, intensity=3.2, noiseStrength=8, noiseFrequency=0.3, noiseScrollSpeed=2,
                   colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 0.97, 'b': 0.85, 'a': 1}}, {'t': 0.2, 'color': {'r': 1, 'g': 0.72, 'b': 0.28, 'a': 0.95}},
                                            {'t': 0.6, 'color': {'r': 0.95, 'g': 0.32, 'b': 0.07, 'a': 0.6}}, {'t': 1, 'color': {'r': 0.35, 'g': 0.08, 'b': 0.02, 'a': 0}}]})
MUZZLE_SMOKE = dict(material='assets/materials/particle-smoke.esmaterial', blendMode=0, shape=3, shapeAngle=30, shapeRadius=0.5, speedMin=10, speedMax=90, damping=3.0, lifetimeMin=1.8, lifetimeMax=4.6, maxParticles=1200,
                    startSizeMin=2.0, startSizeMax=3.8, endSizeMin=12, endSizeMax=24, intensity=1, noiseStrength=4, noiseFrequency=0.22, noiseScrollSpeed=0.8,
                    colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 0.74, 'b': 0.42, 'a': 0.9}}, {'t': 0.07, 'color': {'r': 0.66, 'g': 0.58, 'b': 0.5, 'a': 0.72}},
                                             {'t': 0.45, 'color': {'r': 0.36, 'g': 0.35, 'b': 0.36, 'a': 0.42}}, {'t': 1, 'color': {'r': 0.2, 'g': 0.2, 'b': 0.22, 'a': 0}}]})
BLAST = dict(material='assets/materials/particle-blast.esmaterial', texture='assets/fx/puff.esimage', blendMode=0, shape=4, shapeRadius=0.05, speedMin=0, speedMax=0.5, lifetimeMin=0.2, lifetimeMax=0.26, maxParticles=40,
             startSizeMin=3, startSizeMax=4, endSizeMin=26, endSizeMax=32, intensity=1, rotationMax=0, angularVelocityMin=0, angularVelocityMax=0,
             colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 1, 'b': 1, 'a': 0.9}}, {'t': 1, 'color': {'r': 1, 'g': 1, 'b': 1, 'a': 0}}]})
TRACER = dict(material='assets/materials/particle-hard.esmaterial', shape=4, shapeRadius=0.12, speedMin=0, speedMax=1.5, damping=1, lifetimeMin=0.35, lifetimeMax=0.75, maxParticles=4000, texture='assets/fx/spark.esimage',
              startSizeMin=1.0, startSizeMax=1.5, endSizeMin=0.15, endSizeMax=0.3, intensity=5, rotationMax=0, angularVelocityMin=0, angularVelocityMax=0,
              colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 0.9, 'b': 0.65, 'a': 1}}, {'t': 0.3, 'color': {'r': 1, 'g': 0.55, 'b': 0.18, 'a': 0.8}}, {'t': 1, 'color': {'r': 0.7, 'g': 0.16, 'b': 0.03, 'a': 0}}]})
SPEED_DUST = dict(material='assets/materials/particle-streak.esmaterial', texture='assets/fx/spark.esimage', shape=2, shapeSize={'x': 340, 'y': 200, 'z': 480},
                  speedMin=0, speedMax=0, lifetimeMin=1.2, lifetimeMax=2.2, maxParticles=400, rate=0, intensity=0,
                  startSizeMin=0.07, startSizeMax=0.15, endSizeMin=0.07, endSizeMax=0.15, renderMode=1, velocityScale=0.09, lengthScale=1.6,
                  rotationMax=0, angularVelocityMin=0, angularVelocityMax=0,
                  colorGradient={'stops': [{'t': 0, 'color': {'r': 0.72, 'g': 0.84, 'b': 1, 'a': 0}}, {'t': 0.2, 'color': {'r': 0.8, 'g': 0.9, 'b': 1, 'a': 0.5}},
                                           {'t': 0.7, 'color': {'r': 0.8, 'g': 0.9, 'b': 1, 'a': 0.5}}, {'t': 1, 'color': {'r': 0.72, 'g': 0.84, 'b': 1, 'a': 0}}]})
IMPACT_FIRE = {**MUZZLE_FIRE, 'shape': 4, 'shapeRadius': 1.2, 'speedMin': 8, 'speedMax': 70, 'lifetimeMax': 0.55, 'endSizeMin': 7, 'endSizeMax': 14}
SMOKE = dict(shape=4, shapeRadius=0.5, speedMin=2, speedMax=11, damping=1.8, lifetimeMin=0.5, lifetimeMax=1.3, maxParticles=260,
             startSizeMin=0.8, startSizeMax=1.6, endSizeMin=3.5, endSizeMax=6.5, intensity=0.9, noiseStrength=3, noiseFrequency=0.3, noiseScrollSpeed=1,
             colorGradient={'stops': [{'t': 0, 'color': {'r': 1, 'g': 0.8, 'b': 0.5, 'a': 0.8}}, {'t': 0.2, 'color': {'r': 0.7, 'g': 0.62, 'b': 0.58, 'a': 0.4}},
                                      {'t': 1, 'color': {'r': 0.4, 'g': 0.42, 'b': 0.48, 'a': 0}}]})

# What a breaker throws up as it breaks (src/showroom.ts): fine water flung up and shoreward off the lip, slowed by the air and
# brought down again, opening into a haze as it goes. Fired a few at a time wherever the sea says a crest is breaking.


def worn(step, plates, metal, seed):
    T = dict(op='stain', texel=True)
    step(**T, faces=plates, pattern='bumps', scale=1.6, octaves=5, threshold=0.5, softness=0.4, roughness=0.6, amount=0.75, seed=seed)
    step(**T, faces=plates, pattern='bumps', scale=4.5, octaves=5, threshold=0.56, softness=0.22, color=[0.1, 0.097, 0.092], roughness=0.7, amount=0.45, seed=seed + 1)
    step(**T, faces=plates, where='edges', reach=0.16, pattern='bumps', scale=0.35, octaves=5, fray=0.8, threshold=0.5, softness=0.14, color=[0.62, 0.62, 0.6], roughness=0.62, amount=0.6, seed=seed + 2)
    step(**T, faces=metal, where='edges', reach=0.06, pattern='bumps', scale=0.12, octaves=4, fray=1, threshold=0.75, softness=0.05, color=[0.42, 0.42, 0.44], roughness=0.3, metallic=0.9, seed=seed + 3)
    step(**T, faces=plates, pattern='scratches', scale=0.7, width=0.01, threshold=0.5, softness=0.3, color=[0.6, 0.6, 0.6], roughness=0.3, amount=0.5, seed=seed + 4)
    step(**T, faces={'not': {'tag': ['lens']}}, where='cavity', reach=0.12, threshold=0.3, softness=0.12, color=[0.016, 0.014, 0.012], roughness=0.95, metallic=0, amount=0.9)


def turret_source():
    S = []
    def step(**k): S.append(k); return k
    def oct(w, h, c): return [[-w + c, -h], [w - c, -h], [w, -h + c], [w, h - c], [w - c, h], [-w + c, h], [-w, h - c], [-w, -h + c]]
    UPPER = [0.24, 0.26, 0.29]; DARK = [0.095, 0.1, 0.11]; ACCENT = [0.6, 0.15, 0.03]
    step(op='cylinder', radius=1.5, height=0.34, sides=24, at=[0, 0.17, 0], tag='ring', color=DARK)
    step(op='loft', sections=[{'at': [0, 0.98, z], 'points': oct(w, h, c)} for (z, w, h, c) in [(-1.75, 1.1, 0.5, 0.2), (-0.8, 1.45, 0.66, 0.26), (0.7, 1.42, 0.66, 0.26), (1.7, 1.0, 0.48, 0.18)]], curve=1, tag='house', color=UPPER)
    step(op='box', size=[1.7, 0.62, 0.5], at=[0, 0.92, -1.95], tag='house', color=UPPER)
    step(op='box', size=[3.5, 0.26, 0.34], at=[0, 1.52, -0.65], tag='optic', color=DARK)
    for x in (1.72, -1.72):
        step(op='box', size=[0.16, 0.34, 0.42], at=[x, 1.52, -0.65], tag='optic', color=DARK)
        step(op='box', size=[0.1, 0.16, 0.05], at=[x, 1.52, -0.43], tag='lens', color=[0.3, 0.6, 1.0])
    step(op='cylinder', radius=0.36, height=0.1, sides=16, at=[-0.55, 1.69, 0.15], tag='hatch', color=DARK)
    step(op='box', size=[0.55, 0.14, 0.8], at=[0.55, 1.71, -1.05], tag='hatch', color=DARK)
    step(op='loft', path=[[1.0, 1.6, -1.5], [1.0, 2.9, -1.72]], section={'radius': 0.035}, sides=6, tag='whip', color=DARK)
    for x in (1.0, -1.0):
        step(op='box', size=[0.36, 0.8, 0.5], at=[x, 0.95, 1.72], tag='cheek', color=DARK)
    S[-1]['id'] = 'blockout'
    src = {'version': 1, 'smoothAngle': 28, 'material': {'roughness': 0.42, 'metallic': 0, 'coat': SHIP_COAT[0], 'coatRoughness': SHIP_COAT[1], 'emissive': [16, 16, 16]}, 'steps': S}
    step(op='paint', faces={'tag': ['ring', 'optic', 'hatch', 'whip', 'cheek']}, color=[0.3, 0.31, 0.34], roughness=0.34, metallic=0.9)
    step(op='paint', faces='lens', glow=0.12, roughness=0.08)
    step(op='panels', faces='house', size=1.1, uneven=0.8, gap=0.05, height=[0.02, 0.07], bevel=0.02, tones=0.18, seed=7, tag='plate')
    step(op='panels', faces='plate', size=0.42, uneven=0.75, gap=0.02, height=[0.004, 0.012], bevel=0.004, tones=0.07, seed=19, tag='plate')
    P = {'tag': ['plate', 'plateSide']}
    step(op='paint', faces={**P, 'within': {'min': [None, None, -1.1], 'max': [None, None, -0.72]}}, color=ACCENT, roughness=0.44)
    step(op='paint', faces={**P, 'facing': '+y', 'tolerance': 30}, color=[0.15, 0.158, 0.172], roughness=0.5)
    rnd = random.Random(5)
    for i in range(7):
        w, l, h = rnd.uniform(0.14, 0.4), rnd.uniform(0.16, 0.5), rnd.uniform(0.04, 0.1)
        step(op='box', size=[w, h, l], at=[rnd.uniform(-0.9, 0.9), 1.64 + h / 2, rnd.uniform(-0.3, 1.0)], tag='gear', color=[rnd.uniform(0.09, 0.2)] * 3)
    step(op='paint', faces='gear', roughness=0.4, metallic=0.75)
    S[-1]['id'] = 'dense'
    T = dict(op='stain', texel=True)
    for x, view in ((1.4, '+x'), (-1.4, '-x')):
        for k in range(4):
            step(**T, faces=P, line={'points': [[0.62 + k * 0.2, -1.5], [0.62 + k * 0.2, -1.22]], 'width': 0.03, 'from': view}, hard=True, color=[0.04, 0.042, 0.048], roughness=0.35, metallic=0.8)
    worn(step, P, {'tag': ['plate', 'plateSide', 'ring', 'optic', 'hatch', 'cheek', 'gear']}, 61)
    step(op='decimate', **{'from': 'blockout'}, ratio=1)
    src['normalBake'] = {'from': 'dense', 'size': min(MAP, 1024), 'distance': 0.12, 'color': True, 'surface': True, 'occlusion': {'samples': 24, 'size': 256, 'reach': 0.6}}
    return src


def raider_source():
    S = []
    def step(**k): S.append(k); return k
    def oct(w, h, c): return [[-w + c, -h], [w - c, -h], [w, -h + c], [w, h - c], [w - c, h], [-w + c, h], [-w, h - c], [-w, -h + c]]
    HULL = [0.21, 0.2, 0.195]; DARK = [0.08, 0.08, 0.086]; ACCENT = [0.55, 0.06, 0.04]; HOT = [1.0, 0.45, 0.12]
    step(op='loft', sections=[{'at': [0, 0, z], 'points': oct(w, h, c)} for (z, w, h, c) in [(-18, 3.2, 2.4, 0.8), (-8, 4.6, 3.0, 1.0), (4, 3.8, 2.4, 0.8), (14, 2.2, 1.5, 0.5), (22, 0.9, 0.7, 0.25)]], curve=1, tag='hull', color=HULL)
    step(op='loft', sections=[{'at': [0, 2.3, z], 'points': oct(w, h, c)} for (z, w, h, c) in [(-12, 1.6, 0.9, 0.3), (-2, 2.0, 1.2, 0.4), (7, 1.3, 0.8, 0.3)]], curve=1, tag='hull', color=HULL)
    step(op='box', size=[1.5, 0.7, 3.6], at=[0, 2.75, 5.2], tag='lens', color=[1.0, 0.16, 0.08])
    step(op='box', size=[0.5, 5.2, 8.5], at=[0, 5.2, -11.5], tag='fin', color=HULL)
    step(op='box', size=[0.7, 0.5, 5], at=[0, 8.0, -12.5], tag='fin', color=DARK)
    for side in (1, -1):
        step(op='box', size=[9.5, 1.1, 11], at=[side * 8.6, -0.4, -6.5], tag='wing', color=HULL)
        step(op='loft', sections=[{'at': [side * 13.2, -0.4, z], 'points': oct(w, h, c)} for (z, w, h, c) in [(-9, 1.6, 1.2, 0.4), (2, 1.5, 1.1, 0.35), (12, 0.9, 0.7, 0.25), (17.5, 0.35, 0.3, 0.1)]], curve=1, tag='prong', color=HULL)
        step(op='loft', path=[[side * 13.2, -0.4, 16.5], [side * 13.2, -0.4, 21.5]], section={'radius': 0.24}, sides=8, tag='barrel', color=DARK)
        step(op='box', size=[4.2, 3.4, 9.5], at=[side * 6.0, 0.5, -17.2], tag='engine', color=HULL)
        step(op='loft', path=[[side * 6.0, 0.5, -21.6], [side * 6.0, 0.5, -24.0]], section={'radius': 1.55}, sides=14, tag='nozzle', color=DARK)
        step(op='box', size=[2.1, 2.1, 0.3], at=[side * 6.0, 0.5, -23.7], tag='burn', color=HOT)
        step(op='box', size=[0.5, 0.5, 0.5], at=[side * 14.9, -0.4, -7], tag='lamp', color=[1.0, 0.1, 0.05])
    for x in (0.55, -0.55):
        step(op='loft', path=[[x, -0.5, 20.5], [x, -0.5, 24.5]], section={'radius': 0.2}, sides=8, tag='barrel', color=DARK)
    S[-1]['id'] = 'blockout'
    src = {'version': 1, 'smoothAngle': 28, 'material': {'roughness': 0.46, 'metallic': 0, 'coat': 0.12, 'coatRoughness': 0.3, 'emissive': [16, 16, 16]}, 'steps': S}
    step(op='paint', faces={'tag': ['barrel', 'nozzle']}, color=[0.2, 0.2, 0.22], roughness=0.32, metallic=0.9)
    step(op='paint', faces='lens', glow=0.2, roughness=0.08)
    step(op='paint', faces='burn', glow=0.9)
    step(op='paint', faces='lamp', glow=1)
    step(op='panels', faces={'tag': ['hull', 'wing', 'prong', 'engine', 'fin']}, size=3.2, uneven=0.8, gap=0.12, height=[0.05, 0.18], bevel=0.05, tones=0.2, seed=13, tag='plate')
    step(op='panels', faces='plate', size=1.2, uneven=0.75, gap=0.05, height=[0.01, 0.03], bevel=0.012, tones=0.08, seed=29, tag='plate')
    P = {'tag': ['plate', 'plateSide']}
    step(op='paint', faces={**P, 'within': {'min': [None, None, 8.5], 'max': [None, None, 11.5]}}, color=ACCENT, roughness=0.44)
    step(op='paint', faces={**P, 'within': {'min': [None, None, -12.5], 'max': [None, None, -10.2]}}, color=ACCENT, roughness=0.44)
    step(op='paint', faces={**P, 'within': {'min': [None, 6.4, None], 'max': [None, 7.7, None]}}, color=ACCENT, roughness=0.44)
    S[-1]['id'] = 'dense'
    T = dict(op='stain', texel=True)
    step(**T, faces=P, pattern='bumps', scale=4.5, octaves=5, threshold=0.5, softness=0.4, roughness=0.62, amount=0.75, seed=71)
    step(**T, faces=P, pattern='bumps', scale=12, octaves=5, threshold=0.56, softness=0.22, color=[0.05, 0.048, 0.046], roughness=0.72, amount=0.45, seed=72)
    step(**T, faces=P, where='edges', reach=0.4, pattern='bumps', scale=0.9, octaves=5, fray=0.8, threshold=0.5, softness=0.14, color=[0.5, 0.5, 0.5], roughness=0.6, amount=0.6, seed=73)
    step(**T, faces=P, pattern='scratches', scale=2.2, width=0.01, threshold=0.5, softness=0.3, color=[0.5, 0.5, 0.5], roughness=0.3, amount=0.45, seed=74)
    step(**T, faces={'not': {'tag': ['lens', 'burn', 'lamp']}}, where='cavity', reach=0.35, threshold=0.3, softness=0.12, color=[0.012, 0.011, 0.01], roughness=0.95, metallic=0, amount=0.9)
    for side in (1, -1):
        step(**T, faces={'not': {'tag': ['burn', 'lens', 'lamp']}}, near={'at': [side * 6.0, 0.5, -24], 'radius': 4.5}, color=[1.0, 0.4, 0.1], glow=0.06, amount=0.7)
    step(op='decimate', **{'from': 'blockout'}, ratio=1)
    src['normalBake'] = {'from': 'dense', 'size': min(MAP, 1024), 'distance': 0.3, 'color': True, 'surface': True, 'occlusion': {'samples': 24, 'size': 256, 'reach': 2.0}}
    return src


def guns_source():
    S = []
    def step(**k): S.append(k); return k
    DARK = [0.095, 0.1, 0.11]; STEEL = [0.13, 0.13, 0.14]
    step(op='lathe', axis='x', profile=[[0, 0.82], [0.4, 0.82], [0.4, -0.82], [0, -0.82]], sides=16, tag='drum', color=DARK)
    step(op='box', size=[1.7, 0.66, 0.4], at=[0, 0, 0.32], tag='shield', color=[0.24, 0.26, 0.29])
    for x in (0.5, -0.5):
        step(op='box', size=[0.6, 0.52, 0.44], at=[x, 0, 0.72], tag='bag', color=[0.05, 0.05, 0.052])
        step(op='lathe', axis='z', at=[x, 0, 0], profile=[[0, 5.3], [0.12, 5.3], [0.12, MUZZLE], [0.23, MUZZLE], [0.23, 5.25], [0.15, 5.2], [0.165, 2.8], [0.2, 2.7], [0.2, 1.6], [0.25, 1.5], [0.25, 0.4], [0, 0.4]], sides=14, tag='barrel', color=STEEL)
        for z in (3.6, 4.4):
            step(op='lathe', axis='z', at=[x, 0, z], profile=[[0.14, 0.05], [0.19, 0.05], [0.19, -0.05], [0.14, -0.05]], closed=True, sides=14, tag='band', color=DARK)
    step(op='loft', path=[[0, -0.34, 0.5], [0, -0.34, 1.9]], section={'radius': 0.085}, sides=8, tag='buffer', color=DARK)
    S[-1]['id'] = 'blockout'
    src = {'version': 1, 'smoothAngle': 40, 'material': {'roughness': 0.4, 'metallic': 0, 'coat': 0.1, 'coatRoughness': 0.3}, 'steps': S}
    step(op='paint', faces={'tag': ['barrel', 'band', 'buffer', 'drum']}, roughness=0.44, metallic=0.85)
    step(op='paint', faces='bag', roughness=0.85, metallic=0)
    step(op='panels', faces='shield', size=0.7, uneven=0.7, gap=0.03, height=[0.01, 0.04], bevel=0.01, tones=0.15, seed=3, tag='plate')
    S[-1]['id'] = 'dense'
    T = dict(op='stain', texel=True)
    P = {'tag': ['plate', 'plateSide']}
    worn(step, P, {'tag': ['plate', 'plateSide', 'drum', 'band', 'buffer']}, 83)
    for x in (0.5, -0.5):
        step(**T, faces='barrel', near={'at': [x, 0, MUZZLE], 'radius': 1.3}, pattern='bumps', scale=0.5, octaves=3, threshold=0.25, softness=0.4, color=[0.03, 0.028, 0.026], roughness=0.8, amount=0.85, seed=31)
        step(**T, faces='barrel', near={'at': [x, 0, 2.0], 'radius': 1.4}, pattern='scratches', scale=0.4, width=0.012, threshold=0.5, softness=0.3, color=[0.5, 0.5, 0.52], roughness=0.25, amount=0.5, seed=37)
    step(op='decimate', **{'from': 'blockout'}, ratio=1)
    src['normalBake'] = {'from': 'dense', 'size': min(MAP, 1024), 'distance': 0.08, 'color': True, 'surface': True, 'occlusion': {'samples': 24, 'size': 256, 'reach': 0.5}}
    return src


# Where the frigate is parted: between the accent band amidships and the bridge, where no lettering, window or lamp lies across it.
SHIP_PARTING = -8.0


# The frigate is two lengths, fore and aft of the parting, each a model with a map half the size hers was. She is built whole,
# exactly as before, and the length that is not wanted is cut away: so the two are made at the same time on two workers, each
# is a quarter of the work, and together they have half the texels she had. They are not two of the same part: her two sides
# would be, mirrored, but a mirrored copy of a mesh is drawn inside out, so she is parted across and not along.
def ship_source(part='fore'):
    rnd = random.Random(11)
    def keep_part(S):
        S.append({'op': 'slice', 'axis': 'z', 'at': SHIP_PARTING})
        S.append({'op': 'delete', 'faces': {'within': {'max': [None, None, SHIP_PARTING]} if part == 'fore' else {'min': [None, None, SHIP_PARTING]}}})
    S=[]
    def step(**k): S.append(k); return k
    def oct(w,h,c): return [[-w+c,-h],[w-c,-h],[w,-h+c],[w,h-c],[w-c,h],[-w+c,h],[-w,h-c],[-w,-h+c]]
    def loft(tag,color,rows,x=0.0,**k):
        step(op='loft',sections=[{'at':[x,y,z],'points':oct(w,h,c)} for (z,w,h,c,y) in rows],curve=1,tag=tag,color=color,**k)
    def nozzle(x,y,z,r):
        step(op='lathe',axis='z',at=[x,y,z],profile=[[0,0.3],[r*0.74,0.3],[r*0.8,-r*0.3],[r,-r*1.25],[r*0.9,-r*1.25],[r*0.42,-r*0.32],[0,-r*0.32]],sides=24,tag='nozzle',color=[0.06,0.055,0.05])
        step(op='lathe',axis='z',at=[x,y,z-r*0.36],profile=[[0,0],[r*0.42,0],[r*0.42,-0.08],[0,-0.08]],sides=24,tag='thrust',color=[0.5,0.78,1.0])
        for k in (0.4,0.74):
            rr=r*(0.8+0.2*k)
            step(op='lathe',axis='z',at=[x,y,z-r*(0.3+0.95*k)],profile=[[rr-0.05,0.13],[rr+0.17,0.13],[rr+0.17,-0.13],[rr-0.05,-0.13]],closed=True,sides=24,tag='rib',color=[0.1,0.105,0.115])
        step(op='lathe',axis='z',at=[x,y,z-1.3],profile=[[r*1.02,0.9],[r*1.2,0.9],[r*1.2,-0.9],[r*1.02,-0.9]],sides=24,tag='cowl',color=[0.1,0.105,0.115])

    THROAT={'tag':'nozzle','facing':'-z','tolerance':70}
    HULL=[0.33,0.34,0.35]; UPPER=[0.24,0.26,0.29]; DARK=[0.095,0.1,0.11]; WARM=[1.0,0.8,0.5]; ACCENT=[0.6,0.15,0.03]
    def at(z):
        for a,b in zip(HULL_SECTIONS,HULL_SECTIONS[1:]):
            if a[0]<=z<=b[0]:
                t=(z-a[0])/(b[0]-a[0]); return [a[i]+(b[i]-a[i])*t for i in range(5)]
        return list(HULL_SECTIONS[0] if z<HULL_SECTIONS[0][0] else HULL_SECTIONS[-1])
    loft('hull',HULL,HULL_SECTIONS)
    loft('upper',UPPER,[(-36,5,2.2,1,6.8),(-20,5.6,2.7,1.2,7.3),(-6,4.5,2.2,1.0,6.6),(5,3,1.2,0.6,5.1)])
    step(op='box',size=[6.2,2.2,9],at=[0,10.2,-23],tag='bridge',color=UPPER)
    step(op='box',size=[4.6,1.8,6.4],at=[0,12.2,-22.6],tag='bridge',color=UPPER)
    step(op='box',size=[3.0,1.0,3.6],at=[0,13.6,-23.4],tag='bridge',color=UPPER)
    step(op='box',size=[4.0,0.42,0.12],at=[0,12.5,-19.36],tag='window',color=WARM)
    step(op='box',size=[0.12,0.42,4.6],at=[2.32,12.5,-22.0],tag='window',color=WARM)
    step(op='box',size=[0.12,0.42,4.6],at=[-2.32,12.5,-22.0],tag='window',color=WARM)
    step(op='box',size=[5.4,0.3,0.12],at=[0,10.5,-18.46],tag='window',color=WARM)
    for (x,y,z,h,r) in [(0,14.1,-23.8,8.5,0.14),(1.0,14.1,-24.6,4.6,0.09),(-1.2,13.1,-25.4,5.5,0.08)]:
        step(op='loft',path=[[x,y,z],[x,y+h,z-0.5]],section={'radius':r},sides=8,tag='mast',color=DARK)
    step(op='box',size=[1.8,0.22,1.1],at=[0,18.4,-24.2],tag='mast',color=DARK)
    step(op='cylinder',radius=1.1,height=0.25,sides=16,at=[1.9,11.5,-26.5],tag='mast',color=DARK)
    step(op='box',size=[1.4,4.2,24],at=[0,-7.2,-16],tag='keel',color=DARK)
    step(op='box',size=[2.8,1.4,14],at=[0,-9.8,-18],tag='keel',color=DARK)
    loft('strake',UPPER,[(-42,1.3,1.5,0.5,-0.4),(-28,1.5,1.9,0.6,-0.4),(-4,1.4,1.7,0.6,-0.6),(10,0.8,1.0,0.35,-0.9)],x=0)
    S[-1]['sections']=[{'at':[at(z)[1]+w*0.55,y,z],'points':oct(w,h,c)} for (z,w,h,c,y) in [(-42,1.3,1.5,0.5,-0.4),(-28,1.5,1.9,0.6,-0.4),(-4,1.4,1.7,0.6,-0.6),(10,0.8,1.0,0.35,-0.9)]]
    loft('nacelle',DARK,[(-46,3.2,3.2,1.0,-1),(-36,3.8,3.6,1.2,-1),(-18,3.2,3.0,1.0,-1),(-8,1.8,1.6,0.6,-1)],x=17)
    step(op='box',size=[6.5,1.4,11],at=[12.4,-0.9,-30],tag='pylon',color=DARK)
    step(op='box',size=[1.3,1.7,15],at=[3.3,-1.4,46],tag='prong',color=UPPER)
    step(op='box',size=[0.7,0.9,6],at=[3.3,-1.4,56],tag='prong',color=DARK)
    step(op='box',size=[0.55,6.5,8.5],at=[7.2,8.4,-38.5],tag='fin',color=UPPER)
    step(op='transform',faces='fin',rotate=[0,0,-24],pivot=[7.2,5.4,-38.5])
    nozzle(17,-1,-46,2.4)
    step(op='mirror',faces={'tag':['strake','nacelle','pylon','prong','fin','nozzle','rib','thrust','cowl']},axis='x',at=0)
    nozzle(4.5,0,-44,3.2); nozzle(-4.5,0,-44,3.2)
    loft('shield',DARK,[(-44.9,8.2,4.8,2.0,0),(-43.9,8.2,4.8,2.0,0)])
    step(op='box',size=[0.8,9.2,1.0],at=[0,0,-45.3],tag='shield',color=DARK)
    for sx in (1,-1):
        for sy in (1,-1):
            step(op='box',size=[1.1,0.8,1.0],at=[sx*7.0,sy*3.6,-45.3],tag='shield',color=UPPER)
    for (_,(jx,jy,jz),(dx,dy,dz)) in JETS:
        step(op='box',size=[1.5 if dx else 1.3,1.5 if dy else 1.3,2.2],at=[jx-dx*0.35,jy-dy*0.35,jz],tag='jet',color=DARK)
        step(op='box',size=[0.5 if dx else 0.8,0.5 if dy else 0.8,1.5],at=[jx+dx*0.5,jy+dy*0.5,jz],tag='jetMouth',color=[0.04,0.04,0.045])
    for (_,x,z,s) in TURRETS:
        y=mount_height(x,z,s)
        step(op='cylinder',radius=1.9,height=0.5,sides=24,at=[x,y+0.25*s,z],tag='turret',color=DARK)
        step(op='cylinder',radius=1.6,height=0.3,sides=24,at=[x,y+0.65*s,z],tag='turret',color=DARK)
    keep_part(S)
    S[-1]['id']='blockout'

    src={'version':1,'smoothAngle':28,'material':{'roughness':0.42,'metallic':0,'coat':SHIP_COAT[0],'coatRoughness':SHIP_COAT[1],'emissive':[16,16,16],'detail':SHIP_DETAIL},'steps':S}
    if True:
        step(op='paint',faces={'tag':['nacelle','pylon','keel']},roughness=0.46,metallic=0.2)
        step(op='paint',faces={'tag':['mast','turret','cowl','rib']},color=[0.3,0.31,0.34],roughness=0.32,metallic=0.9)
        step(op='paint',faces={'tag':['jet','jetMouth']},roughness=0.4,metallic=0.8)
        step(op='paint',faces='nozzle',color=[0.2,0.19,0.185],roughness=0.36,metallic=1)
        step(op='paint',faces=THROAT,color=[0.03,0.03,0.035],roughness=0.6,metallic=0.3)
        step(op='paint',faces='shield',roughness=0.5,metallic=0.3)
        step(op='paint',faces='window',glow=0.1,roughness=0.08)
        step(op='paint',faces='thrust',glow=1)
        step(op='panels',faces='hull',size=4.4,uneven=0.85,gap=0.1,height=[0.05,0.2],bevel=0.06,tones=0.2,along=[0,0,1],seed=5,tag='plate')
        step(op='panels',faces={'tag':['upper','bridge','strake','fin']},size=2.3,uneven=0.8,gap=0.08,height=[0.04,0.13],bevel=0.045,tones=0.18,along=[0,0,1],seed=9,tag='plate')
        step(op='panels',faces={'tag':['nacelle','pylon','keel','prong','shield']},size=2.8,uneven=0.8,gap=0.09,height=[0.04,0.14],bevel=0.05,tones=0.22,along=[0,0,1],seed=14,tag='trim')
        step(op='panels',faces={'tag':'plate','within':{'min':[None,None,-46],'max':[None,None,46]}},size=1.25,uneven=0.75,gap=0.04,height=[0.006,0.022],bevel=0.008,tones=0.07,along=[0,0,1],seed=31,tag='plate')
        P={'tag':['plate','plateSide']}
        step(op='paint',faces={**P,'facing':'-y','tolerance':52},color=[0.11,0.115,0.125],roughness=0.48)
        step(op='paint',faces={**P,'within':{'min':[None,-3,-3.4],'max':[None,None,0.2]}},color=ACCENT,roughness=0.44)
        step(op='paint',faces={**P,'within':{'min':[None,-3,0.2],'max':[None,None,1.4]}},color=[0.62,0.62,0.6],roughness=0.44)
        step(op='paint',faces={'tag':['trim','trimSide'],'within':{'min':[None,None,-14],'max':[None,None,-9]}},color=ACCENT,roughness=0.44)
        step(op='paint',faces={**P,'within':{'min':[None,5,-41.5],'max':[None,None,-39.5]}},color=ACCENT,roughness=0.44)
        for side in (1,-1):
            for row,(y0,z0,z1,dz) in enumerate([(1.5,-34,2,1.5),(2.7,-34,-2,1.5)]):
                z=z0
                while z<z1:
                    if rnd.random()<0.72:
                        a=at(z); x=a[1]+0.01
                        lit=rnd.random()<0.8
                        step(op='box',size=[0.16,0.34,0.62],at=[side*x,a[4]+y0,z],tag='port' if lit else 'portDark',color=WARM if lit else [0.03,0.035,0.04])
                    z+=dz*(1 if rnd.random()<0.8 else 2)
            z=-33
            while z<0:
                if rnd.random()<0.7:
                    step(op='box',size=[0.16,0.3,0.55],at=[side*(5.25 if z<-8 else 4.3),7.6,z],tag='port',color=WARM)
                z+=1.4
        step(op='paint',faces='port',glow=0.13,roughness=0.08)
        step(op='paint',faces='portDark',roughness=0.1,metallic=0.2)
        for i in range(46):
            z=rnd.uniform(-2,40) if i<30 else rnd.uniform(-42,-28)
            a=at(z); top=a[4]+a[2]; half=a[1]-a[3]-0.5
            if z<5 and z>-37: top=None
            x=rnd.uniform(-half,half)
            if top is None or half<0.6: continue
            w,l,h=rnd.uniform(0.4,1.6),rnd.uniform(0.5,2.6),rnd.uniform(0.12,0.45)
            step(op='box',size=[w,h,l],at=[x,top+h/2-0.02,z],tag='gear',color=[rnd.uniform(0.09,0.22)]*3)
        for (x,z0,z1) in [(1.6,2,38),(-1.6,2,38),(2.2,-43,-37),(-2.2,-43,-37)]:
            pts=[[x*(at(z)[1]/at(z0)[1]) if z0>0 else x,at(z)[4]+at(z)[2]+0.1,z] for z in [z0+(z1-z0)*k/6 for k in range(7)]]
            step(op='loft',path=pts,section={'radius':0.11},sides=8,tag='pipe',color=[0.16,0.15,0.14])
        step(op='paint',faces={'tag':['gear','pipe']},roughness=0.4,metallic=0.75)
        for (x,y,z,c) in [(17,2.75,-20,[1,0.05,0.03]),(-17,2.75,-20,[0.05,1,0.2]),(0,22.75,-24.3,[1,1,1]),(3.3,-0.4,58.9,[1,1,1]),(-3.3,-0.4,58.9,[1,1,1]),(0,-10.6,-12,[1,0.05,0.03])]:
            step(op='box',size=[0.28,0.2,0.28],at=[x,y,z],tag='lamp',color=c)
        step(op='paint',faces='lamp',glow=1)
        # What was added since the first cut (ports, deck gear, pipes, lamps) is cut to the same length.
        keep_part(S)
        S[-1]['id']='dense'
        A={'tag':['plate','plateSide','trim','trimSide']}; G={'tag':['plate','plateSide','trim','trimSide','gear','pipe','turret','cowl','rib']}
        T=dict(op='stain',texel=True)
        step(**T,faces={'tag':['plate']},line={'points':[[3.0,at(30)[4]+at(30)[2]+0.12,30],[4.2,at(8)[4]+at(8)[2]+0.12,8]],'width':0.16},hard=True,color=[0.66,0.66,0.64])
        step(**T,faces={'tag':['plate']},line={'points':[[-3.0,at(30)[4]+at(30)[2]+0.12,30],[-4.2,at(8)[4]+at(8)[2]+0.12,8]],'width':0.16},hard=True,color=[0.66,0.66,0.64])
        WHITE=[0.7,0.7,0.68]
        for (text,height,y0,z0,xmin,weight) in [('27',2.3,-1.75,16.4,4.0,0.17),('KESTREL',1.25,-1.02,-18.6,11.4,0.085)]:
            strokes,length=lettering(text,height)
            for side in (1,-1):
                box={'min':[xmin,None,z0-length-1],'max':[None,None,z0+1]} if side>0 else {'min':[None,None,z0-length-1],'max':[-xmin,None,z0+1]}
                for stroke in strokes:
                    pts=[[y0+v,(z0-u) if side>0 else (z0-length+u)] for (u,v) in stroke]
                    step(**T,faces={'tag':['plate','plateSide'],'within':box},line={'points':pts,'width':weight,'from':'+x' if side>0 else '-x'},hard=True,color=WHITE,roughness=0.5)
        strokes,length=lettering('27',3.0)
        for stroke in strokes:
            step(**T,faces={'tag':['plate','plateSide'],'within':{'min':[None,0,9],'max':[None,None,31]}},line={'points':[[length/2-u,18.4+v] for (u,v) in stroke],'width':0.26,'from':'+y'},hard=True,color=[0.07,0.073,0.08],roughness=0.5)
        step(**T,faces={'tag':['window','port']},pattern='bumps',scale=2.6,octaves=2,threshold=0.56,softness=0.2,color=[0.5,0.62,0.8],glow=0.04,amount=0.85,seed=61)
        step(**T,faces={'tag':['window','port']},pattern='bumps',scale=0.9,octaves=2,threshold=0.62,softness=0.25,color=[1.0,0.6,0.28],glow=0.15,amount=0.6,seed=67)
        FRAME=dict(hard=True,color=[0.04,0.042,0.048],glow=0,roughness=0.35,metallic=0.8)
        for k in range(1,8): step(**T,faces='window',line={'points':[[-2.0+k*0.5,12.2],[-2.0+k*0.5,12.8]],'width':0.055,'from':'+z'},**FRAME)
        for k in range(1,10): step(**T,faces='window',line={'points':[[-2.7+k*0.54,10.3],[-2.7+k*0.54,10.7]],'width':0.055,'from':'+z'},**FRAME)
        for view in ('+x','-x'):
            for k in range(1,8): step(**T,faces='window',line={'points':[[12.2,-24.3+k*0.575],[12.8,-24.3+k*0.575]],'width':0.055,'from':view},**FRAME)
        step(**T,faces=A,pattern='bumps',scale=6,octaves=5,threshold=0.5,softness=0.4,roughness=0.6,amount=0.75,seed=21)
        step(**T,faces=A,pattern='bumps',scale=1.3,octaves=4,threshold=0.5,softness=0.45,roughness=0.26,amount=0.55,seed=27)
        step(**T,faces=A,pattern='bumps',scale=19,octaves=5,threshold=0.56,softness=0.22,color=[0.1,0.097,0.092],roughness=0.7,amount=0.5,seed=9)
        step(**T,faces=A,pattern='bumps',scale=2.4,octaves=5,stretch=[1,1,9],threshold=0.6,softness=0.14,color=[0.07,0.065,0.06],roughness=0.82,amount=0.5,seed=41)
        step(**T,faces=A,pattern='bumps',scale=1.6,octaves=4,stretch=[1,1,12],threshold=0.66,softness=0.1,color=[0.6,0.6,0.59],roughness=0.6,amount=0.3,seed=47)
        step(**T,faces=A,where='edges',reach=0.5,pattern='bumps',scale=0.9,octaves=5,fray=0.8,threshold=0.5,softness=0.14,color=[0.62,0.62,0.6],roughness=0.62,amount=0.6,seed=2)
        step(**T,faces=G,where='edges',reach=0.16,pattern='bumps',scale=0.3,octaves=4,fray=1,threshold=0.8,softness=0.04,color=[0.3,0.3,0.31],roughness=0.3,metallic=0.9,seed=4)
        step(**T,faces='plate',pattern='scratches',scale=3.2,width=0.012,threshold=0.5,softness=0.3,color=[0.6,0.6,0.6],roughness=0.3,amount=0.6,seed=3)
        step(**T,faces={'tag':['plate','trim']},pattern='scratches',scale=1.1,width=0.012,threshold=0.5,softness=0.3,roughness=0.28,amount=0.45,seed=13)
        step(**T,faces={'tag':['plate','trim']},pattern='pores',scale=0.5,width=0.18,threshold=0.5,softness=0.2,color=[0.045,0.04,0.036],roughness=0.9,amount=0.6,seed=8)
        for y in (4.12,4.42,-4.12,-4.42):
            step(**T,faces={'tag':['trim','trimSide'],'within':{'min':[None,None,None],'max':[None,None,-44.5]}},line={'points':[[-4.6,y],[4.6,y]],'width':0.07,'from':'-z'},hard=True,color=[0.02,0.02,0.022],roughness=0.7,metallic=0.2)
        step(**T,faces={'not':{'tag':['window','port','lamp','thrust']}},where='cavity',reach=0.35,threshold=0.3,softness=0.12,color=[0.016,0.014,0.012],roughness=0.95,metallic=0,amount=0.9)
        for (x,y,z,r) in [(4.5,0,-47,12),(-4.5,0,-47,12),(17,-1,-49,8.5),(-17,-1,-49,8.5)]:
            step(**T,faces={'not':{'tag':['thrust','lamp','window','port','nozzle','rib','cowl']}},near={'at':[x,y,z],'radius':r},pattern='bumps',scale=2.5,octaves=4,threshold=0.3,softness=0.3,color=[0.018,0.016,0.014],roughness=0.86,amount=0.82,seed=30)
            step(**T,faces={'tag':['nozzle','rib','cowl']},near={'at':[x,y,z+1.2],'radius':5.2},pattern='bumps',scale=1.4,octaves=3,threshold=0.2,softness=0.4,color=[0.5,0.3,0.16],roughness=0.3,amount=0.75,seed=51)
            step(**T,faces={'tag':['nozzle','rib','cowl']},near={'at':[x,y,z+0.2],'radius':3.2},color=[0.2,0.24,0.5],roughness=0.24,amount=0.8)
            step(**T,faces=THROAT,near={'at':[x,y,z+2.2],'radius':3.6 if r>10 else 2.9},color=[0.45,0.7,1.0],glow=0.5,amount=0.95)
        step(op='decimate',**{'from':'blockout'},ratio=1)
        src['normalBake']={'from':'dense','size':MAP//2,'distance':0.7,'color':True,'surface':True,'occlusion':{'samples':36,'size':min(1024,MAP//4),'reach':3.0}}
    return src


GATE_RADIUS = 170.0
FLARES = {'white': (1.0, 1.0, 1.0), 'red': (1.0, 0.08, 0.04), 'green': (0.08, 1.0, 0.25), 'bolt': (1.0, 0.6, 0.24)}
STROBES = [('StrobeMast', (0, 23.1, -24.3), 'white', 0.55), ('StrobeKeel', (0, -10.95, -12), 'red', 0.5), ('NavPort', (17, 3.05, -20), 'red', 0.42), ('NavStarboard', (-17, 3.05, -20), 'green', 0.42),
           ('BowPort', (3.3, -0.1, 59.1), 'white', 0.34), ('BowStarboard', (-3.3, -0.1, 59.1), 'white', 0.34)]

GATE_ARCS = 6


def gate_wear(step, plates, metal, lit, seed):
    """The wear every part of a gate takes, laid on its maps: grime, streaks, worn edges, bare metal, scratches, pores and dark recesses."""
    T=dict(op='stain',texel=True)
    A={'tag':['plate','plateSide']}
    step(**T,faces=A,pattern='bumps',scale=22,octaves=5,threshold=0.5,softness=0.4,roughness=0.64,amount=0.75,seed=seed)
    step(**T,faces=A,pattern='bumps',scale=5,octaves=4,threshold=0.5,softness=0.45,roughness=0.3,amount=0.5,seed=seed+6)
    step(**T,faces=A,pattern='bumps',scale=60,octaves=5,threshold=0.56,softness=0.22,color=[0.1,0.097,0.092],roughness=0.7,amount=0.5,seed=seed-12)
    step(**T,faces=A,pattern='bumps',scale=8,octaves=5,stretch=[9,1,1],threshold=0.62,softness=0.14,color=[0.07,0.065,0.06],roughness=0.82,amount=0.45,seed=seed+20)
    step(**T,faces=A,where='edges',reach=1.6,pattern='bumps',scale=3,octaves=5,fray=0.8,threshold=0.5,softness=0.14,color=[0.62,0.62,0.6],roughness=0.62,amount=0.6,seed=seed-19)
    step(**T,faces={'tag':['plate','plateSide',*metal]},where='edges',reach=0.6,pattern='bumps',scale=1.1,octaves=4,fray=1,threshold=0.8,softness=0.04,color=[0.3,0.3,0.31],roughness=0.3,metallic=0.9,seed=seed-17)
    step(**T,faces='plate',pattern='scratches',scale=11,width=0.012,threshold=0.5,softness=0.3,color=[0.6,0.6,0.6],roughness=0.3,amount=0.5,seed=seed-18)
    step(**T,faces='plate',pattern='pores',scale=1.7,width=0.18,threshold=0.5,softness=0.2,color=[0.045,0.04,0.036],roughness=0.9,amount=0.6,seed=seed-13)
    step(**T,faces={'not':{'tag':lit}},where='cavity',reach=1.2,threshold=0.3,softness=0.12,color=[0.016,0.014,0.012],roughness=0.95,metallic=0,amount=0.9)
    return T


# A gate is a ring of six alike parts and two towers. The ring is one part, a sixth of it with the node it carries, drawn six
# times round: its map is a sixteenth the size the whole gate's was and as fine on the metal, and it is made once. The towers,
# the mast and the lamps, which are not alike all round, are a model of their own.
def gate_arc_source():
    S=[]
    def step(**k): S.append(k); return k
    R=GATE_RADIUS
    STEEL=[0.27,0.28,0.3]; DARK=[0.1,0.105,0.115]; LIGHT=[0.4,0.41,0.42]
    turn=360/GATE_ARCS
    step(op='lathe',axis='z',arc=turn,profile=[[R-8,-11],[R+8,-11],[R+12,0],[R+8,11],[R-8,11],[R-12,0]],closed=True,sides=36//GATE_ARCS,tag='ring',color=STEEL)
    step(op='lathe',axis='z',arc=turn,profile=[[R-12.2,-4],[R-12.2,4],[R-13.4,4],[R-13.4,-4]],closed=True,sides=36//GATE_ARCS,tag='band',color=[0.07,0.2,0.4])
    # A slice of a lathe about z begins at -y and turns toward +x: brought round so the part lies either side of +x, where its node stands.
    step(op='transform',faces={'tag':['ring','band']},rotate=[0,0,90-turn/2],pivot=[0,0,0])
    step(op='box',size=[30,22,34],at=[R+4,0,0],tag='node',color=LIGHT)
    step(op='box',size=[14,30,20],at=[R+22,0,0],tag='node',color=DARK)
    step(op='box',size=[10,2.5,46],at=[R+14,0,0],tag='node',color=STEEL)
    step(op='box',size=[16,6,6],at=[R-19,0,0],tag='prong',color=DARK)
    step(op='box',size=[3,8,8],at=[R-28,0,0],tag='emit',color=[0.16,0.4,0.7])
    S[-1]['id']='blockout'
    src={'version':1,'smoothAngle':30,'material':{'roughness':0.5,'metallic':0,'coat':0.15,'coatRoughness':0.3,'emissive':[14,14,14]},'steps':S}
    step(op='paint',faces='prong',color=[0.3,0.31,0.34],roughness=0.32,metallic=0.9)
    step(op='paint',faces='band',glow=0.16,roughness=0.3)
    step(op='paint',faces='emit',glow=0.55,roughness=0.3)
    step(op='panels',faces='ring',size=15,uneven=0.8,gap=0.7,height=[0.25,1.0],bevel=0.3,tones=0.2,seed=5,tag='plate')
    step(op='panels',faces='node',size=8,uneven=0.8,gap=0.5,height=[0.18,0.7],bevel=0.22,tones=0.2,seed=9,tag='plate')
    step(op='panels',faces='plate',size=6.4,uneven=0.75,gap=0.24,height=[0.04,0.12],bevel=0.05,tones=0.07,seed=31,tag='plate')
    S[-1]['id']='dense'
    T=gate_wear(step,['plate'],['prong'],['emit','band'],21)
    step(**T,faces={'not':{'tag':['emit','band']}},near={'at':[R-24,0,0],'radius':20},color=[0.25,0.5,0.9],glow=0.05,amount=0.7)
    step(op='decimate',**{'from':'blockout'},ratio=1)
    src['normalBake']={'from':'dense','size':1024,'distance':2.5,'color':True,'surface':True,'occlusion':{'samples':25,'size':256,'reach':10.0}}
    return src


def gate_source():
    S=[]
    def step(**k): S.append(k); return k
    R=GATE_RADIUS
    STEEL=[0.27,0.28,0.3]; DARK=[0.1,0.105,0.115]; LIGHT=[0.4,0.41,0.42]; ACCENT=[0.6,0.15,0.03]; WARM=[1.0,0.8,0.5]
    step(op='box',size=[18,26,22],at=[0,R+34,0],tag='tower',color=LIGHT)
    step(op='box',size=[12,13,14],at=[0,R+15,0],tag='tower',color=DARK)
    step(op='box',size=[12,14,14],at=[0,R+54,0],tag='tower',color=STEEL)
    step(op='loft',path=[[0,R+61,0],[0,R+94,0]],section={'radius':0.9},sides=8,tag='mast',color=DARK)
    step(op='box',size=[8,2,5],at=[0,R+86,0],tag='mast',color=DARK)
    step(op='box',size=[8,40,8],at=[0,-(R+30),0],tag='tower',color=DARK)
    step(op='box',size=[34,3,24],at=[0,-(R+51),0],tag='tower',color=LIGHT)
    for z in (7.2,-7.2):
        step(op='box',size=[10,1.4,0.5],at=[0,R+55,z],tag='window',color=WARM)
    S[-1]['id']='blockout'

    src={'version':1,'smoothAngle':30,'material':{'roughness':0.5,'metallic':0,'coat':0.15,'coatRoughness':0.3,'emissive':[14,14,14]},'steps':S}
    step(op='paint',faces='mast',color=[0.3,0.31,0.34],roughness=0.32,metallic=0.9)
    step(op='paint',faces='window',glow=0.12,roughness=0.08)
    step(op='panels',faces='tower',size=8,uneven=0.8,gap=0.5,height=[0.18,0.7],bevel=0.22,tones=0.2,seed=9,tag='plate')
    step(op='panels',faces='plate',size=6.4,uneven=0.75,gap=0.24,height=[0.04,0.12],bevel=0.05,tones=0.07,seed=31,tag='plate')
    P={'tag':['plate','plateSide']}
    step(op='paint',faces={**P,'within':{'min':[-26,R+2,None],'max':[26,R+22,None]}},color=ACCENT,roughness=0.44)
    step(op='paint',faces={**P,'within':{'min':[-20,-(R+54),None],'max':[20,-(R+48),None]}},color=[0.62,0.62,0.6],roughness=0.44)
    rnd=random.Random(23)
    for z in (11.02,-11.02):
        for row in range(4):
            x=-7.5
            while x<7.6:
                if rnd.random()<0.75: step(op='box',size=[1.0,0.9,0.4],at=[x,R+24+row*5,z],tag='port',color=WARM)
                x+=2.1
    step(op='paint',faces='port',glow=0.14,roughness=0.08)
    # The lamps on the six nodes are here and not on the part that is drawn six times: red to port, green to starboard, white between.
    for k in range(6):
        a=math.radians(k*60); c,sn=math.cos(a),math.sin(a)
        tone=[1,0.05,0.03] if c<-0.1 else [0.05,1,0.2] if c>0.1 else [1,1,1]
        for z in (10.6,-10.6):
            step(op='box',size=[1.6,1.6,1.6],at=[(R+29.2)*c,(R+29.2)*sn,z],tag='lamp',color=tone)
    step(op='box',size=[1.4,1.4,1.4],at=[0,R+95,0],tag='lamp',color=[1,1,1])
    step(op='paint',faces='lamp',glow=1)
    S[-1]['id']='dense'
    gate_wear(step,['plate'],['mast'],['window','port','lamp'],21)
    step(op='decimate',**{'from':'blockout'},ratio=1)
    src['normalBake']={'from':'dense','size':1024,'distance':2.5,'color':True,'surface':True,'occlusion':{'samples':25,'size':256,'reach':10.0}}
    return src


# Kestrel Anchorage, after the multi-view design: a command tower of octagonal tiers over a hub, four dock wings in a cross
# (two frigate berths each, one wing ending in an open repair dock), and the refinery, tanks and radiators hung below.
# It is three models so that each has a map of its own: the core, a dock wing drawn three times, and the wing with the dock.
# L, a frigate's length, is 104; the station spans 8 L and a berth is cut to a frigate with room to spare.
STATION = dict(span=416.0, hub=96.0, berth=dict(inner=40.0, outer=112.0, fore=170.0, aft=318.0), bay=dict(start=330.0, end=480.0, half=58.0))
STATION_TONES = dict(PLATE=[0.4, 0.385, 0.36], PALE=[0.5, 0.48, 0.44], DARK=[0.095, 0.1, 0.11], STEEL=[0.26, 0.27, 0.29], WINE=[0.3, 0.065, 0.07],
                     WARM=[1.0, 0.72, 0.32], CYAN=[0.3, 0.85, 1.0], COPPER=[0.34, 0.2, 0.11], YELLOW=[0.8, 0.52, 0.06], DECK=[0.15, 0.152, 0.16])


def station_finish(S, step, plates, metal, glows, size, big=18.0, small=6.5, seed=5):
    """What every part of the station is finished with: plating in two sizes, its wear, and the dark of its recesses."""
    src = {'version': 1, 'smoothAngle': 30, 'material': {'roughness': 0.5, 'metallic': 0, 'coat': 0.15, 'coatRoughness': 0.3, 'emissive': [14, 14, 14]}, 'steps': S}
    step(op='paint', faces={'tag': metal}, color=[0.3, 0.31, 0.34], roughness=0.32, metallic=0.9)
    for tag, glow in glows.items():
        step(op='paint', faces=tag, glow=glow, roughness=0.1)
    step(op='panels', faces={'tag': plates}, size=big, uneven=0.8, gap=0.7, height=[0.25, 1.0], bevel=0.3, tones=0.2, seed=seed, tag='plate')
    step(op='panels', faces='plate', size=small, uneven=0.75, gap=0.24, height=[0.04, 0.12], bevel=0.05, tones=0.07, seed=seed + 26, tag='plate')
    S[-1]['id'] = 'dense'
    T = dict(op='stain', texel=True)
    A = {'tag': ['plate', 'plateSide']}
    lit = list(glows)
    step(**T, faces=A, pattern='bumps', scale=22, octaves=5, threshold=0.5, softness=0.4, roughness=0.64, amount=0.75, seed=seed + 16)
    step(**T, faces=A, pattern='bumps', scale=60, octaves=5, threshold=0.56, softness=0.22, color=[0.1, 0.097, 0.092], roughness=0.7, amount=0.5, seed=seed + 4)
    step(**T, faces=A, pattern='bumps', scale=8, octaves=5, stretch=[1, 9, 1], threshold=0.62, softness=0.14, color=[0.07, 0.065, 0.06], roughness=0.82, amount=0.4, seed=seed + 36)
    step(**T, faces=A, where='edges', reach=1.6, pattern='bumps', scale=3, octaves=5, fray=0.8, threshold=0.5, softness=0.14, color=[0.62, 0.62, 0.6], roughness=0.62, amount=0.6, seed=seed + 2)
    step(**T, faces={'tag': ['plate', 'plateSide', *metal]}, where='edges', reach=0.6, pattern='bumps', scale=1.1, octaves=4, fray=1, threshold=0.8, softness=0.04, color=[0.3, 0.3, 0.31], roughness=0.3, metallic=0.9, seed=seed + 3)
    step(**T, faces='plate', pattern='scratches', scale=11, width=0.012, threshold=0.5, softness=0.3, color=[0.6, 0.6, 0.6], roughness=0.3, amount=0.5, seed=seed + 1)
    step(**T, faces={'not': {'tag': lit}}, where='cavity', reach=1.2, threshold=0.3, softness=0.12, color=[0.016, 0.014, 0.012], roughness=0.95, metallic=0, amount=0.9)
    step(op='decimate', **{'from': 'blockout'}, ratio=1)
    src['normalBake'] = {'from': 'dense', 'size': size, 'distance': 2.5, 'color': True, 'surface': True, 'occlusion': {'samples': 25, 'size': 512, 'reach': 10.0}}
    return src


# The hub and the tower are the same on all four sides, so they are one quarter drawn four times: the whole of them is built as
# it always was and all but the quarter between +x and +z is cut away, which leaves the look of every side what it was. Its map
# is a sixteenth the size the whole core's was. What is not alike all round (the masts above, the refinery, tanks, pod and
# radiators below) is the other model, with a map a quarter the size.
def station_tower_source():
    S = []
    def step(**k): S.append(k); return k
    PLATE, DARK, STEEL, WINE, WARM, CYAN = (STATION_TONES[k] for k in ('PLATE', 'DARK', 'STEEL', 'WINE', 'WARM', 'CYAN'))
    rnd = random.Random(41)
    FLAT = math.cos(math.radians(22.5))
    # The hub the wings meet at, and the tower over it: four octagonal tiers, each smaller, with a collar between.
    step(op='lathe', axis='y', profile=[[0, -24], [98, -24], [104, -16], [104, 16], [98, 24], [0, 24]], sides=8, tag='hub', color=WINE)
    tiers = [(24, 58, 124, 116), (58, 92, 94, 86), (92, 122, 66, 58), (122, 146, 45, 40)]
    for y0, y1, r0, r1 in tiers:
        step(op='lathe', axis='y', profile=[[0, y0], [r0 - 4, y0], [r0, y0 + 4], [r1, y1 - 3], [r1 - 4, y1], [0, y1]], sides=8, tag='tier', color=PLATE)
    step(op='lathe', axis='y', profile=[[0, 146], [28, 146], [26, 158], [0, 158]], sides=8, tag='cap', color=STEEL)
    for y, r in ((57, 121), (91, 91), (121, 63)):
        step(op='lathe', axis='y', profile=[[r - 6, y - 2.5], [r + 1.5, y - 2.5], [r + 1.5, y + 2.5], [r - 6, y + 2.5]], closed=True, sides=8, tag='collar', color=WINE)
    # The command deck's glass, all the way round.
    step(op='lathe', axis='y', profile=[[43.6, 131], [44.5, 131], [42.1, 139], [41.2, 139]], closed=True, sides=8, tag='glass', color=CYAN)
    step(op='transform', faces={'tag': ['hub', 'tier', 'cap', 'collar', 'glass']}, rotate=[0, 22.5, 0], pivot=[0, 0, 0])
    # Lit ports on the +z face of each tier, then the same on the other seven.
    for y0, y1, r0, r1 in tiers[:3]:
        for row, y in enumerate((y0 + 11, y0 + 19, y0 + 27)):
            if y > y1 - 6: continue
            r = r0 + (r1 - r0) * (y - y0 - 4) / (y1 - y0 - 7)
            half = r * math.sin(math.radians(22.5)) - 7
            x = -half
            while x <= half:
                # A port astride the middle of a face would be cut in two by the quarter's edge: it is moved to one side of it.
                if rnd.random() < 0.72: step(op='box', size=[3.0, 1.7, 1.2], at=[x if abs(x) > 2.2 else 2.6, y, r * FLAT + 0.25], tag='port', color=WARM)
                x += 5.2
    step(op='array', faces='port', count=8, rotate=[0, 45, 0], pivot=[0, 0, 0])
    # Where each wing is made fast.
    step(op='box', size=[86, 42, 14], at=[0, 0, 98], tag='socket', color=STEEL)
    step(op='box', size=[60, 30, 6], at=[0, 0, 107], tag='socketDark', color=DARK)
    step(op='array', faces={'tag': ['socket', 'socketDark']}, count=4, rotate=[0, 90, 0], pivot=[0, 0, 0])
    # The quarter: everything is cut along x = 0 and z = 0, and what is not between +x and +z is taken away.
    step(op='slice', axis='x', at=0)
    step(op='slice', axis='z', at=0)
    step(op='delete', faces={'within': {'max': [0, None, None]}})
    step(op='delete', faces={'within': {'max': [None, None, 0]}})
    S[-1]['id'] = 'blockout'
    return station_finish(S, step, ['tier', 'hub', 'socket'], ['cap', 'socketDark'], {'port': 0.14, 'glass': 0.3}, 1024)


STATION_TOWERS = 4


def station_source():
    S = []
    def step(**k): S.append(k); return k
    PLATE, PALE, DARK, STEEL, WINE, WARM, CYAN, COPPER = (STATION_TONES[k] for k in ('PLATE', 'PALE', 'DARK', 'STEEL', 'WINE', 'WARM', 'CYAN', 'COPPER'))
    # Masts and aerials.
    step(op='box', size=[10, 12, 10], at=[0, 164, 0], tag='cap', color=STEEL)
    step(op='loft', path=[[0, 158, 0], [0, 232, 0]], section={'radius': 1.6}, sides=8, tag='mast', color=DARK)
    step(op='box', size=[9, 2, 5], at=[0, 214, 0], tag='mast', color=DARK)
    for x, z, h in ((15, 6, 42), (-12, 11, 30), (8, -15, 50), (-17, -8, 26), (20, -4, 18)):
        step(op='loft', path=[[x, 156, z], [x, 156 + h, z]], section={'radius': 0.7}, sides=6, tag='mast', color=DARK)
    step(op='box', size=[2.2, 2.2, 2.2], at=[0, 233.5, 0], tag='lamp', color=WARM)
    # Below: the refinery's trunk, its decks, four tanks, the pod at the foot and the radiators.
    step(op='cylinder', radius=24, height=132, sides=16, at=[0, -88, 0], tag='trunk', color=DARK)
    for y in (-50, -98, -138):
        step(op='lathe', axis='y', profile=[[22, y - 2], [56, y - 2], [56, y + 2], [22, y + 2]], closed=True, sides=16, tag='deck', color=STEEL)
    for x, z, r, h in ((60, 0, 31, 88), (-60, 0, 31, 88), (0, 58, 22, 70), (0, -58, 22, 70)):
        step(op='cylinder', radius=r, height=h, sides=12, at=[x, -92, z], tag='tank', color=PALE)
        for y in (-92 + h / 2 - 9, -92, -92 - h / 2 + 9):
            step(op='cylinder', radius=r + 1.4, height=6, sides=12, at=[x, y, z], tag='band', color=WINE)
        step(op='cylinder', radius=r * 0.55, height=6, sides=12, at=[x, -92 + h / 2 + 3, z], tag='deck', color=STEEL)
        step(op='loft', path=[[x * 0.35, -36, z * 0.35], [x, -36, z], [x, -92 + h / 2 + 6, z]], section={'radius': 3.2}, sides=8, tag='pipe', color=DARK)
        step(op='loft', path=[[x * 0.4, -146, z * 0.4], [x * 0.92, -146, z * 0.92], [x * 0.92, -92 - h / 2, z * 0.92]], section={'radius': 2.4}, sides=8, tag='pipe', color=DARK)
    for a in range(8):
        t = math.radians(a * 45 + 22.5)
        step(op='loft', path=[[math.cos(t) * 30, -30, math.sin(t) * 30], [math.cos(t) * 30, -148, math.sin(t) * 30]], section={'radius': 1.8}, sides=6, tag='pipe', color=DARK)
    step(op='lathe', axis='y', profile=[[0, -150], [42, -150], [48, -160], [48, -182], [38, -197], [18, -206], [0, -206]], sides=8, tag='pod', color=PLATE)
    step(op='lathe', axis='y', profile=[[47.4, -168], [49.6, -168], [49.6, -174], [47.4, -174]], closed=True, sides=8, tag='collar', color=WINE)
    step(op='lathe', axis='y', profile=[[41.6, -190.5], [43.0, -190.5], [45.4, -187], [44.0, -187]], closed=True, sides=8, tag='glass', color=CYAN)
    step(op='loft', path=[[0, -206, 0], [0, -244, 0]], section={'radius': 1.3}, sides=6, tag='mast', color=DARK)
    step(op='box', size=[2, 2, 2], at=[0, -245, 0], tag='lamp', color=[1.0, 0.1, 0.05])
    step(op='loft', path=[[34, -176, 16], [70, -182, 40], [70, -226, 40]], section={'radius': 2.4}, sides=8, tag='pipe', color=DARK)
    for i in range(3):
        step(op='box', size=[84, 1.6, 26], at=[112, -182 - i * 20, 46], tag='radiator', color=COPPER)
        step(op='box', size=[86, 2.4, 2.4], at=[112, -182 - i * 20, 32], tag='pipe', color=DARK)
    S[-1]['id'] = 'blockout'
    return station_finish(S, step, ['tank', 'pod'], ['mast', 'pipe', 'trunk', 'deck', 'cap'], {'glass': 0.3, 'lamp': 1.0}, 2048)


def station_wing_source(bay):
    S = []
    def step(**k): S.append(k); return k
    def oct(w, h, c): return [[-w + c, -h], [w - c, -h], [w, -h + c], [w, h - c], [w - c, h], [-w + c, h], [-w, h - c], [-w, -h + c]]
    PLATE, PALE, DARK, STEEL, WINE, WARM, YELLOW, DECK = (STATION_TONES[k] for k in ('PLATE', 'PALE', 'DARK', 'STEEL', 'WINE', 'WARM', 'YELLOW', 'DECK'))
    rnd = random.Random(73 if bay else 59)
    B, D = STATION['berth'], STATION['bay']
    # The spar, from the hub out: along +z, the way every wing is built before it is turned to its place.
    rows = [(92, 40, 18, 7), (124, 37, 17, 7), (D['start'] + 6, 36, 16, 6)] if bay else [(92, 40, 18, 7), (124, 37, 17, 7), (300, 35, 16, 6), (392, 32, 14, 6), (STATION['span'], 24, 10, 5)]
    step(op='loft', sections=[{'at': [0, 0, z], 'points': oct(w, h, c)} for (z, w, h, c) in rows], curve=1, tag='spar', color=PLATE)
    end = rows[-1][0]
    for z in (150, 246) + (() if bay else (346,)):
        step(op='box', size=[80, 40, 12], at=[0, 0, z], tag='collar', color=WINE)
    # The housing along its back, the cargo on it, and a crane to work it.
    top = min(end - 20, 300)
    step(op='box', size=[42, 10, top - 128], at=[0, 20, (top + 128) / 2], tag='house', color=PALE)
    for _ in range(26):
        w, h, l = rnd.uniform(5, 9), rnd.uniform(4, 6.5), rnd.uniform(7, 13)
        tone = rnd.choice([[0.62, 0.28, 0.06], [0.2, 0.21, 0.23], [0.3, 0.31, 0.33], [0.13, 0.2, 0.28], [0.34, 0.07, 0.07]])
        step(op='box', size=[w, h, l], at=[rnd.uniform(-15, 15), 25 + h / 2, rnd.uniform(136, top - 8)], tag='cargo', color=tone)
    cz = top - 34
    for x in (16, -16):
        step(op='box', size=[2.6, 18, 2.6], at=[x, 34, cz], tag='crane', color=YELLOW)
    step(op='box', size=[36, 2.6, 2.6], at=[0, 43, cz], tag='crane', color=YELLOW)
    step(op='box', size=[5, 5, 5], at=[6, 39.5, cz], tag='gear', color=DARK)
    step(op='cylinder', radius=7, height=4, sides=12, at=[0, 27, 112], tag='gear', color=DARK)
    step(op='box', size=[9, 5, 12], at=[0, 31.5, 112], tag='house', color=PALE)
    step(op='loft', path=[[0, 31.5, 118], [0, 31.5, 132]], section={'radius': 0.9}, sides=6, tag='gear', color=DARK)
    # Lit ports down both sides.
    for side in (1, -1):
        for y in (5.5, -5.5):
            z = 100.0
            while z < end - 10:
                w = 37 - (z - 124) * 2 / 176 if z > 124 else 40 - (z - 92) * 3 / 32
                if z > 300: w = 35 - (z - 300) * 3 / 92
                clear = all(abs(z - c) > 9 for c in (150, 246, 346))
                if clear and rnd.random() < 0.7 and z < 386: step(op='box', size=[1.0, 1.8, 3.4], at=[side * (w + 0.3), y, z], tag='port', color=WARM)
                z += 6.4
        step(op='loft', path=[[side * 13, -18.5, 100], [side * 13, -18.5, end - 14]], section={'radius': 2.2}, sides=8, tag='gear', color=DARK)
        # A berth: two arms and a beam, a frigate's length and beam inside with room to spare, and lamps along it.
        for z in (B['fore'], B['aft']):
            step(op='box', size=[B['outer'] - B['inner'] + 8, 8, 8], at=[side * (B['inner'] + B['outer']) / 2, 0, z], tag='arm', color=PLATE)
            step(op='box', size=[9.5, 9.5, 9.5], at=[side * B['outer'], 0, z], tag='collar', color=WINE)
        step(op='box', size=[8, 8, B['aft'] - B['fore']], at=[side * B['outer'], 0, (B['fore'] + B['aft']) / 2], tag='arm', color=PLATE)
        for z in (B['fore'] + 34, B['aft'] - 34):
            step(op='box', size=[16, 5, 12], at=[side * (B['inner'] + 8), 0, z], tag='gear', color=DARK)
            step(op='box', size=[12, 5, 10], at=[side * (B['outer'] - 9), 0, z], tag='gear', color=DARK)
        z = B['fore'] + 12
        while z < B['aft'] - 6:
            step(op='box', size=[1.6, 1.6, 1.6], at=[side * (B['outer'] + 4.6), 0, z], tag='lamp', color=WARM)
            z += 22
        step(op='loft', path=[[side * (B['outer'] - 2), 4, B['fore']], [side * (B['outer'] - 2), 26, B['fore']]], section={'radius': 0.8}, sides=6, tag='gear', color=DARK)
        step(op='box', size=[1.8, 1.8, 1.8], at=[side * (B['outer'] - 2), 27, B['fore']], tag='lamp', color=[1.0, 0.1, 0.05] if side > 0 else [0.05, 1.0, 0.2])
    if bay:
        # The open repair dock: a floor, two walls and a back, wide enough for a frigate with her nacelles, and two gantries over it.
        mid, long = (D['start'] + D['end']) / 2, D['end'] - D['start']
        step(op='box', size=[D['half'] * 2 + 12, 6, long], at=[0, -15, mid], tag='floor', color=DECK)
        step(op='box', size=[D['half'] * 2 + 12, 40, 10], at=[0, 2, D['start'] + 1], tag='wall', color=PLATE)
        for side in (1, -1):
            step(op='box', size=[12, 34, long], at=[side * D['half'], 2, mid], tag='wall', color=PLATE)
            step(op='box', size=[13, 5, long - 8], at=[side * D['half'], 21.5, mid], tag='collar', color=WINE)
            step(op='box', size=[15, 46, 15], at=[side * D['half'], 6, D['end'] - 4], tag='wall', color=PALE)
            step(op='loft', path=[[side * D['half'], 29, D['end'] - 4], [side * D['half'], 48, D['end'] - 4]], section={'radius': 0.8}, sides=6, tag='gear', color=DARK)
            step(op='box', size=[1.8, 1.8, 1.8], at=[side * D['half'], 49, D['end'] - 4], tag='lamp', color=WARM)
            for z in (D['start'] + 20, D['start'] + 56, D['start'] + 92, D['start'] + 128):
                step(op='box', size=[0.8, 3.0, 14], at=[side * (D['half'] - 6.3), 4, z], tag='port', color=WARM)
            step(op='box', size=[0.9, 0.5, long - 24], at=[side * 20, -11.8, mid], tag='mark', color=WARM)
        step(op='box', size=[0.9, 0.5, long - 24], at=[0, -11.8, mid], tag='mark', color=WARM)
        for z in (D['start'] + 44, D['start'] + 108):
            for side in (1, -1):
                step(op='box', size=[3.2, 30, 3.2], at=[side * (D['half'] - 12), 3, z], tag='crane', color=YELLOW)
            step(op='box', size=[D['half'] * 2 - 20, 3.2, 3.2], at=[0, 19.5, z], tag='crane', color=YELLOW)
            step(op='box', size=[7, 7, 7], at=[rnd.uniform(-20, 20), 15, z], tag='gear', color=DARK)
    else:
        step(op='loft', path=[[0, 9, STATION['span'] - 6], [0, 46, STATION['span'] - 6]], section={'radius': 0.9}, sides=6, tag='gear', color=DARK)
        step(op='box', size=[2, 2, 2], at=[0, 47, STATION['span'] - 6], tag='lamp', color=WARM)
        step(op='box', size=[20, 14, 3], at=[0, 0, STATION['span'] + 1], tag='collar', color=WINE)
    S[-1]['id'] = 'blockout'
    glows = {'port': 0.14, 'lamp': 1.0, **({'mark': 0.1} if bay else {})}
    return station_finish(S, step, ['spar', 'house', 'arm', 'wall'], ['gear'], glows, 2048, big=16.0, small=6.0, seed=73 if bay else 59)


# The dry dock she is shown in (src/showroom.ts): a hall about a berth, open at one end to the stars, built and finished as
# the station is (plating in two sizes, its wear, the dark of its recesses) and there to be lit: lamps under its roof and its
# walkways, a deck polished enough to mirror her, painted stores for the light to take colour from, and the sun coming in at
# its mouth. HANGAR is the hall about the ship lying in it, whose keel is at -6 and whose mast at 23. It is five models, each
# with a map of its own, so that a wall a camera stands beside has texels enough; the two side walls are one, turned about.
HANGAR = dict(at=(0, 9000, 0), half=46, floor=-20, roof=40, back=-74, mouth=96)


def hangar_sources():
    h = HANGAR
    DARK, STEEL, WINE, WARM, YELLOW = (STATION_TONES[k] for k in ('DARK', 'STEEL', 'WINE', 'WARM', 'YELLOW'))
    # A hall's paint: the grey-green of a yard's walls, its frames a shade paler, a deck of polished steel.
    PLATE, PALE, DECK = [0.115, 0.125, 0.122], [0.17, 0.178, 0.174], [0.34, 0.35, 0.37]
    long, tall, wide = h['mouth'] - h['back'], h['roof'] - h['floor'], 2 * h['half']
    half = long / 2

    def maker():
        S = []
        def step(**k): S.append(k); return k
        return S, step

    def finish(S, step, plates, metal, glows, seed, drop, size=1024):
        """The station's finish made for standing next to: the same plating in two sizes, wear and dark recesses, but finer and
        quieter (what reads as weathering from a kilometre off is camouflage from ten metres), on paint a lamp does not bleach.
        The faces nobody sees (the far side of a wall) are taken away first."""
        if drop:
            step(op='delete', faces=drop)
        S[-1]['id'] = 'blockout'
        src = {'version': 1, 'smoothAngle': 30, 'material': {'roughness': 0.55, 'metallic': 0, 'coat': 0.1, 'coatRoughness': 0.35, 'emissive': [5, 5, 5]}, 'steps': S}
        step(op='paint', faces={'tag': metal}, color=[0.16, 0.165, 0.18], roughness=0.38, metallic=0.9)
        for tag, glow in glows.items():
            step(op='paint', faces=tag, glow=glow, roughness=0.1)
        step(op='panels', faces={'tag': plates}, size=9.0, uneven=0.8, gap=0.3, height=[0.1, 0.4], bevel=0.14, tones=0.1, seed=seed, tag='plate')
        S[-1]['id'] = 'dense'
        T = dict(op='stain', texel=True)
        A = {'tag': ['plate', 'plateSide', 'cargo']}
        step(**T, faces=A, pattern='bumps', scale=22, octaves=5, threshold=0.5, softness=0.4, roughness=0.66, amount=0.5, seed=seed + 16)
        step(**T, faces=A, pattern='bumps', scale=46, octaves=5, threshold=0.58, softness=0.25, color=[0.06, 0.058, 0.055], roughness=0.72, amount=0.3, seed=seed + 4)
        step(**T, faces=A, pattern='bumps', scale=8, octaves=5, stretch=[1, 9, 1], threshold=0.64, softness=0.14, color=[0.045, 0.042, 0.04], roughness=0.82, amount=0.3, seed=seed + 36)
        step(**T, faces=A, where='edges', reach=0.3, pattern='bumps', scale=2.2, octaves=5, fray=0.8, threshold=0.62, softness=0.1, color=[0.24, 0.24, 0.235], roughness=0.5, amount=0.25, seed=seed + 2)
        step(**T, faces={'tag': ['plate', 'plateSide', *metal]}, where='edges', reach=0.22, pattern='bumps', scale=1.1, octaves=4, fray=1, threshold=0.8, softness=0.04, color=[0.3, 0.3, 0.31], roughness=0.3, metallic=0.9, seed=seed + 3)
        step(**T, faces='plate', pattern='scratches', scale=11, width=0.01, threshold=0.5, softness=0.3, color=[0.4, 0.4, 0.4], roughness=0.3, amount=0.25, seed=seed + 1)
        step(**T, faces={'not': {'tag': list(glows)}}, where='cavity', reach=0.9, threshold=0.3, softness=0.12, color=[0.012, 0.011, 0.01], roughness=0.95, metallic=0, amount=0.9)
        step(op='decimate', **{'from': 'blockout'}, ratio=1)
        src['normalBake'] = {'from': 'dense', 'size': size, 'distance': 1.5, 'color': True, 'surface': True, 'occlusion': {'samples': 25, 'size': 512, 'reach': 8.0}}
        return src

    # A side wall, its inner face at x = 0 and the hall on its -x side: ribs, a walkway with its rail and the lamps under it,
    # a run of pipes and a tray of cable above that, louvres low down.
    S, step = maker()
    step(op='box', size=[4, tall, long], at=[2, (h['roof'] + h['floor']) / 2, 0], tag='wall', color=PLATE)
    step(op='box', size=[2.4, 6, long], at=[-1.2, h['floor'] + 3, 0], tag='skirt', color=DARK)
    step(op='box', size=[1.2, 4.5, long], at=[-0.6, h['roof'] - 4, 0], tag='band', color=WINE)
    bays = [z for z in range(int(-half) + 15, int(half), 28)]
    for z in bays:
        step(op='box', size=[3, tall, 4], at=[-1.5, (h['roof'] + h['floor']) / 2, z], tag='rib', color=PALE)
        step(op='box', size=[7, 3.6, 1.2], at=[-3.5, 9.8, z], tag='gear', color=DARK)
        step(op='box', size=[2.6, 1.2, 5.2], at=[-1.3, 26.5, z], tag='gear', color=DARK)
    step(op='box', size=[8, 0.8, long - 20], at=[-4, 12, 0], tag='gear', color=DARK)
    for y in (14.3, 16.6):
        step(op='loft', path=[[-7.8, y, -half + 10], [-7.8, y, half - 10]], section={'radius': 0.32}, sides=6, tag='gear', color=DARK)
    for z in range(int(-half) + 12, int(half) - 10, 14):
        step(op='box', size=[0.5, 4.6, 0.5], at=[-7.8, 14.4, z], tag='gear', color=DARK)
    for y, r in ((24, 1.0), (26.6, 0.8), (29, 1.1)):
        step(op='loft', path=[[-1.5, y, -half + 2], [-1.5, y, half - 2]], section={'radius': r}, sides=8, tag='pipe', color=STEEL)
    step(op='box', size=[2.2, 0.6, long - 6], at=[-1.3, 33, 0], tag='gear', color=DARK)
    for a, b in zip(bays, bays[1:]):
        mid = (a + b) / 2
        step(op='box', size=[3.2, 0.5, 9], at=[-4, 11.35, mid], tag='lamp', color=WARM)
        step(op='box', size=[0.7, 6, 12], at=[-0.35, -7, mid], tag='vent', color=DARK)
        step(op='box', size=[0.5, 9, 14], at=[-0.25, 2, mid], tag='hatch', color=STEEL)
    models = {'hangar-wall': finish(S, step, ['wall', 'rib', 'hatch'], ['gear', 'pipe', 'vent', 'skirt'], {'lamp': 1.0}, 211, {'tag': 'wall', 'facing': '+x', 'tolerance': 10}, 2048)}

    # The roof, its underside at y = 0: girders across, the crane's rails along, ducts, and the lamps in their housings.
    S, step = maker()
    step(op='box', size=[wide + 8, 4, long], at=[0, 2, 0], tag='wall', color=PLATE)
    for z in bays:
        step(op='box', size=[wide, 5, 3], at=[0, -2.5, z], tag='rib', color=PALE)
    for x in (-30, 30):
        step(op='box', size=[2.6, 3, long - 4], at=[x, -1.5, 0], tag='gear', color=DARK)
        step(op='loft', path=[[x * 1.36, -3.4, -half + 3], [x * 1.36, -3.4, half - 3]], section={'radius': 2.2}, sides=10, tag='pipe', color=STEEL)
    for z in (-56, 0, 56):
        for x in (-20, 20):
            step(op='box', size=[22, 1.6, 5.2], at=[x, -5.8, z], tag='house', color=PALE)
            step(op='box', size=[20, 0.4, 3.4], at=[x, -6.7, z], tag='lamp', color=WARM)
            for dx in (-9, 9):
                step(op='box', size=[0.6, 5, 0.6], at=[x + dx, -2.5, z], tag='gear', color=DARK)
    models['hangar-roof'] = finish(S, step, ['wall', 'rib', 'house'], ['gear', 'pipe'], {'lamp': 1.0}, 223, {'tag': 'wall', 'facing': '+y', 'tolerance': 10})

    # The back wall, its inner face at z = 0: the great door of the yard behind, and the gallery the dock is run from.
    S, step = maker()
    step(op='box', size=[wide + 8, tall, 4], at=[0, (h['roof'] + h['floor']) / 2, -2], tag='wall', color=PLATE)
    for x in (-33, 33):
        step(op='box', size=[4, tall, 3], at=[x, (h['roof'] + h['floor']) / 2, 1.5], tag='rib', color=PALE)
    step(op='box', size=[66, 3, 2.4], at=[0, h['floor'] + 47.5, 1.2], tag='rib', color=PALE)
    for x in (-15.6, 15.6):
        step(op='box', size=[30.6, 45, 1.4], at=[x, h['floor'] + 23, 0.7], tag='door', color=STEEL)
        for y in (h['floor'] + 9, h['floor'] + 23, h['floor'] + 37):
            step(op='box', size=[26, 1.4, 0.6], at=[x, y, 1.6], tag='gear', color=DARK)
    step(op='box', size=[1.2, 45, 1.8], at=[0, h['floor'] + 23, 1.0], tag='hazard', color=YELLOW)
    step(op='box', size=[64, 9, 7], at=[0, 31, 3.5], tag='house', color=PALE)
    step(op='box', size=[56, 3.2, 0.6], at=[0, 31.4, 7.2], tag='port', color=WARM)
    for x in (-40, 40):
        step(op='box', size=[4, 10, 2], at=[x, 4, 1], tag='gear', color=DARK)
        step(op='box', size=[1.6, 1.6, 0.8], at=[x, 12, 1.4], tag='lamp', color=[1.0, 0.1, 0.05])
    models['hangar-back'] = finish(S, step, ['wall', 'rib', 'house', 'door'], ['gear'], {'lamp': 1.0, 'port': 0.5}, 227, {'tag': 'wall', 'facing': '-z', 'tolerance': 10})

    # What stands in the hall, about the ship: the crane over her, the blocks under her, the frame of the mouth, and the
    # stores and gear of a working yard.
    S, step = maker()
    rnd = random.Random(239)
    step(op='box', size=[66, 4, 6], at=[0, h['roof'] - 6, 8], tag='crane', color=YELLOW)
    for x in (-30, 30):
        step(op='box', size=[5, 5, 11], at=[x, h['roof'] - 5, 8], tag='gear', color=DARK)
    step(op='box', size=[10, 6, 9], at=[14, h['roof'] - 10, 8], tag='gear', color=DARK)
    step(op='loft', path=[[14, h['roof'] - 13, 8], [14, 26, 8]], section={'radius': 0.35}, sides=6, tag='gear', color=DARK)
    step(op='box', size=[4, 3, 4], at=[14, 24.5, 8], tag='crane', color=YELLOW)
    # The trolley's warning lamps: with nothing on it that glows a model has no map to say where it does, and glows all over.
    for dx in (-4, 4):
        step(op='box', size=[1, 1, 1], at=[14 + dx, h['roof'] - 13.5, 8], tag='lamp', color=[1.0, 0.1, 0.05])
    for z in (-28, 0, 28):
        step(op='box', size=[30, 1.6, 7], at=[0, -7, z], tag='arm', color=PLATE)
        for x in (-11, 11):
            step(op='box', size=[5, 12.2, 7], at=[x, -13.9, z], tag='arm', color=PLATE)
            step(op='box', size=[9, 1, 11], at=[x, h['floor'] + 0.5, z], tag='gear', color=DARK)
    for side in (-1, 1):
        step(op='box', size=[8, tall, 6], at=[side * (h['half'] - 4), (h['roof'] + h['floor']) / 2, h['mouth'] - 3], tag='frame', color=PALE)
        for k in range(8):
            step(op='box', size=[8.4, 3.2, 6.4], at=[side * (h['half'] - 4), h['floor'] + 4 + k * 6.4, h['mouth'] - 3], tag='hazard', color=YELLOW if k % 2 == 0 else DARK)
        step(op='box', size=[3, 3, 3], at=[side * (h['half'] - 9.5), 24, h['mouth'] - 3], tag='gear', color=DARK)
    step(op='box', size=[wide, 7, 6], at=[0, h['roof'] - 3.5, h['mouth'] - 3], tag='frame', color=PALE)
    # Stores: containers stacked along the port wall and by the door, drums, a tender's cart, a ladder to the walkway.
    paints = [[0.5, 0.06, 0.04], [0.06, 0.16, 0.45], [0.06, 0.34, 0.13], [0.6, 0.36, 0.04], [0.55, 0.55, 0.52]]
    for i, (x, z, up) in enumerate([(-34, -58, 0), (-34, -58, 1), (-34, -34, 0), (-34, -10, 0), (-34, -10, 1), (33, -60, 0), (33, -46, 0), (33, -53, 1), (-33, 62, 0)]):
        size = [9, 8, 20] if abs(x) > 33.5 or z > 0 else [10, 8, 12]
        tone = paints[i % len(paints)]
        step(op='box', size=size, at=[x, h['floor'] + 4 + up * 8, z], tag='cargo', color=tone)
        # Its sides are pressed into ribs, as a container's are, and it has a frame of its own colour, darker.
        for k in range(int(size[2] // 1.6)):
            step(op='box', size=[size[0] + 0.5, size[1] - 1.2, 0.7], at=[x, h['floor'] + 4 + up * 8, z - size[2] / 2 + 1.1 + k * 1.6], tag='cargo', color=[c * 0.82 for c in tone])
        for dz in (-size[2] / 2 + 0.3, size[2] / 2 - 0.3):
            step(op='box', size=[size[0] + 0.7, size[1] + 0.3, 0.6], at=[x, h['floor'] + 4 + up * 8, z + dz], tag='cargo', color=[c * 0.6 for c in tone])
    for i in range(7):
        step(op='cylinder', radius=1.5, height=4.4, sides=12, at=[26 + rnd.uniform(-3, 3) + (i % 3) * 3.4, h['floor'] + 2.2, 20 + (i // 3) * 3.6], tag='drum', color=paints[(i * 2) % len(paints)])
    step(op='box', size=[7, 2.4, 12], at=[-22, h['floor'] + 2.6, 40], tag='gear', color=DARK)
    step(op='box', size=[5, 3, 5], at=[-22, h['floor'] + 5.2, 37], tag='cargo', color=YELLOW)
    for x in (-25, -19):
        for z in (35.5, 44.5):
            step(op='cylinder', radius=1.1, height=1.2, sides=10, at=[x, h['floor'] + 1.1, z], tag='gear', color=DARK)
    for x in (h['half'] - 9.2, h['half'] - 6.8):
        step(op='box', size=[0.4, 32, 0.4], at=[x, h['floor'] + 16, -66], tag='gear', color=DARK)
    for k in range(15):
        step(op='box', size=[2.4, 0.3, 0.3], at=[h['half'] - 8, h['floor'] + 2 + k * 2.1, -66], tag='gear', color=DARK)
    models['hangar-gear'] = finish(S, step, ['arm', 'frame'], ['gear', 'drum'], {'lamp': 1.0}, 239, None, 2048)

    # The deck, its top at y = 0: plated flat and polished, with the lines she is brought in along. A finish of its own:
    # what the station's wear would do to a wall would leave a floor nothing to mirror with.
    S, step = maker()
    step(op='box', size=[wide + 8, 4, long], at=[0, -2, 0], tag='deck', color=DECK)
    for x in (-24, 0, 24):
        step(op='box', size=[0.9, 0.1, long - 30], at=[x, 0.05, -4], tag='mark', color=WARM)
    for z in (half - 26, half - 20):
        step(op='box', size=[wide - 10, 0.1, 1.2], at=[0, 0.05, z], tag='mark', color=YELLOW)
    for x, z in [(-38, -30), (38, -30), (-38, 30), (38, 30), (0, -64)]:
        step(op='box', size=[6, 0.12, 6], at=[x, 0.06, z], tag='grate', color=DARK)
    step(op='delete', faces={'tag': 'deck', 'facing': '-y', 'tolerance': 10})
    S[-1]['id'] = 'blockout'
    # A metal mirrors as much as its own colour is bright: polished steel, not black paint, or the deck shows a thirtieth of her.
    step(op='paint', faces='deck', roughness=0.05, metallic=1.0)
    step(op='paint', faces='grate', roughness=0.7, metallic=0.9)
    step(op='paint', faces='mark', glow=0.06, roughness=0.3)
    step(op='panels', faces='deck', size=11.0, uneven=0.55, gap=0.16, height=[0.02, 0.05], bevel=0.03, tones=0.1, seed=251, tag='plate')
    S[-1]['id'] = 'dense'
    T = dict(op='stain', texel=True)
    step(**T, faces='plate', pattern='bumps', scale=40, octaves=4, threshold=0.55, softness=0.3, roughness=0.16, amount=0.5, seed=253)
    step(**T, faces='plate', pattern='scratches', scale=14, width=0.01, threshold=0.5, softness=0.3, color=[0.3, 0.3, 0.31], roughness=0.3, amount=0.35, seed=257)
    step(**T, faces={'tag': ['plate', 'plateSide']}, where='cavity', reach=0.5, threshold=0.3, softness=0.12, color=[0.01, 0.01, 0.01], roughness=0.9, metallic=0, amount=0.9)
    step(op='decimate', **{'from': 'blockout'}, ratio=1)
    models['hangar-deck'] = {'version': 1, 'smoothAngle': 30, 'material': {'roughness': 0.2, 'metallic': 0.7, 'emissive': [5, 5, 5]}, 'steps': S,
                             'normalBake': {'from': 'dense', 'size': 1024, 'distance': 1.0, 'color': True, 'surface': True, 'occlusion': {'samples': 16, 'size': 256, 'reach': 4.0}}}
    # The hall's casing, seen from outside and standing in the sun's way: its walls are drawn from inside only, and with nothing
    # behind them the sun came through. Plain boxes a little outside them, the mouth left open.
    case = [{'op': 'box', 'size': size, 'at': at, 'tag': 'case', 'color': [0.12, 0.125, 0.13]} for size, at in [
        ([wide + 16, 3, long + 8], [0, h['roof'] + 6, (h['mouth'] + h['back']) / 2]), ([wide + 16, 3, long + 8], [0, h['floor'] - 6, (h['mouth'] + h['back']) / 2]),
        ([3, tall + 14, long + 8], [h['half'] + 6.5, (h['roof'] + h['floor']) / 2, (h['mouth'] + h['back']) / 2]), ([3, tall + 14, long + 8], [-h['half'] - 6.5, (h['roof'] + h['floor']) / 2, (h['mouth'] + h['back']) / 2]),
        ([wide + 16, tall + 14, 3], [0, (h['roof'] + h['floor']) / 2, h['back'] - 6.5]),
    ]]
    models['hangar-case'] = {'version': 1, 'smoothAngle': 30, 'material': {'roughness': 0.8, 'metallic': 0.2}, 'steps': case}
    return models


SMALL = {
    'flare': {'version': 1, 'smoothAngle': 80, 'steps': [{'op': 'sphere', 'radius': 1, 'rings': 8, 'sides': 12, 'tag': 'flare', 'color': [1, 1, 1]}]},
    'jet': {'version': 1, 'smoothAngle': 80,
            'steps': [{'op': 'lathe', 'axis': 'z', 'profile': [[0.0, 0.0], [0.16, 0.0], [0.5, -1.2], [0.95, -3.0], [1.3, -5.0], [0.0, -5.0]], 'sides': 20, 'curve': 2, 'tag': 'jet', 'color': [1, 1, 1]}]},
    'gate-field': {'version': 1, 'smoothAngle': 80, 'steps': [{'op': 'plane', 'size': 2, 'tag': 'field', 'color': [1, 1, 1]}, {'op': 'transform', 'rotate': [90, 0, 0]}]},
    'planet': {'version': 1, 'smoothAngle': 80, 'material': {'roughness': 0.92, 'metallic': 0},
               'steps': [{'op': 'sphere', 'radius': 1, 'rings': 64, 'sides': 128, 'tag': 'planet', 'color': [1, 1, 1]}, {'op': 'uv', 'mode': 'sphere'}]},
    'warp': {'version': 1, 'smoothAngle': 80,
             'steps': [{'op': 'lathe', 'axis': 'z', 'sides': 48, 'curve': 3, 'tag': 'warp', 'color': [1, 1, 1],
                        'profile': [[0.0, -WARP['half']], [WARP['radius'] * 0.5, -WARP['half'] * 0.94], [WARP['radius'] * 0.86, -WARP['half'] * 0.78], [WARP['radius'], -WARP['half'] * 0.5],
                                    [WARP['radius'], WARP['half'] * 0.5], [WARP['radius'] * 0.86, WARP['half'] * 0.78], [WARP['radius'] * 0.5, WARP['half'] * 0.94], [0.0, WARP['half']]]}]},
    'shield': {'version': 1, 'smoothAngle': 80, 'steps': [{'op': 'lathe', 'axis': 'z', 'sides': 48, 'tag': 'shield', 'color': [1, 1, 1], 'profile': SHIELD['profile']}]},
    'shell': {'version': 1, 'smoothAngle': 80, 'steps': [{'op': 'sphere', 'radius': 1, 'rings': 48, 'sides': 96, 'tag': 'shell', 'color': [1, 1, 1]}]},
    **{name: {'version': 1, 'smoothAngle': 60, 'material': {'roughness': 0.92, 'metallic': 0},
              'normalBake': {'from': 'dense', 'size': 1024, 'color': True, 'surface': True, 'occlusion': {'samples': 36, 'size': 512, 'reach': 0.35}},
              'steps': [
                  {'op': 'sphere', 'radius': 1, 'rings': 48, 'sides': 96, 'tag': 'rock', 'color': tone},
                  {'op': 'transform', 'scale': squash},
                  {'op': 'displace', 'pattern': 'bumps', 'amplitude': 0.42, 'scale': 1.6, 'octaves': 3, 'seed': seed, 'detail': 0.06},
                  {'op': 'displace', 'pattern': 'bumps', 'amplitude': 0.12, 'scale': 0.45, 'octaves': 4, 'seed': seed + 6, 'detail': 0.04},
                  {'op': 'displace', 'pattern': 'pores', 'amplitude': -0.09, 'scale': 0.7, 'width': 0.5, 'seed': seed + 2, 'detail': 0.035, 'id': 'dense'},
                  {'op': 'stain', 'texel': True, 'pattern': 'bumps', 'scale': 0.9, 'octaves': 5, 'threshold': 0.5, 'softness': 0.3, 'color': [0.3, 0.27, 0.24], 'roughness': 0.85, 'amount': 0.4, 'seed': seed + 3},
                  {'op': 'stain', 'texel': True, 'pattern': 'bumps', 'scale': 0.25, 'octaves': 4, 'threshold': 0.58, 'softness': 0.15, 'color': [0.11, 0.1, 0.095], 'amount': 0.35, 'seed': seed + 9},
                  {'op': 'stain', 'texel': True, 'where': 'edges', 'reach': 0.1, 'threshold': 0.4, 'softness': 0.2, 'color': [0.42, 0.39, 0.35], 'amount': 0.5},
                  {'op': 'stain', 'texel': True, 'where': 'cavity', 'reach': 0.12, 'threshold': 0.3, 'softness': 0.15, 'color': [0.03, 0.028, 0.026], 'amount': 0.8},
                  {'op': 'decimate', 'from': 'dense', 'triangles': 2400, 'error': 0.2},
                  # What she breaks into when the beam has it: the pieces a Breakable lets go (src/wrecks.ts).
                  {'op': 'fracture', 'pieces': 14, 'seed': seed + 11, 'color': [round(c * 1.6, 4) for c in tone]},
              ]}
       for name, seed, squash, tone in [('rock-a', 3, [1.35, 0.85, 1.0], [0.2, 0.185, 0.17]), ('rock-b', 17, [0.9, 1.1, 1.3], [0.17, 0.165, 0.16]), ('rock-c', 29, [1.1, 0.7, 0.8], [0.23, 0.2, 0.17])]},
    **hangar_sources(),
    'buoy': {'version': 1, 'smoothAngle': 40, 'material': {'roughness': 0.55, 'metallic': 0.1},
             'steps': [
                 {'op': 'lathe', 'axis': 'y', 'sides': 20, 'tag': 'float', 'color': [0.62, 0.09, 0.04],
                  'profile': [[0.0, -1.5], [1.5, -1.2], [1.9, -0.3], [1.9, 0.5], [1.5, 0.9], [0.0, 0.9]]},
                 {'op': 'lathe', 'axis': 'y', 'sides': 12, 'tag': 'tower', 'color': [0.78, 0.76, 0.7],
                  'profile': [[0.0, 0.9], [0.75, 0.9], [0.42, 3.9], [0.55, 4.0], [0.55, 4.25], [0.0, 4.25]]},
                 {'op': 'cylinder', 'radius': 0.34, 'height': 0.5, 'sides': 10, 'at': [0, 4.5, 0], 'tag': 'lamp', 'color': [0.12, 0.12, 0.13]},
             ]},
    'plume': {'version': 1, 'smoothAngle': 80,
              'steps': [{'op': 'lathe', 'axis': 'z', 'profile': [[0.0, 0.0], [0.62, 0.0], [0.78, -0.6], [0.5, -3.2], [0.16, -7.5], [0.0, -11.0]], 'sides': 32, 'curve': 3, 'tag': 'plume', 'color': [1, 1, 1]}]},
}

# The sea anchorage (src/showroom.ts), far above the field like the dry dock: a ring of island round a bay, open to the sea on
# one side, with a frigate lying at anchor in the middle of it. The ground is the engine's flat terrain and the sea its water:
# one zone baked from that ground, so the swell shoals on the shelf, breaks on the beach and leaves foam round the stacks.
# In metres. `at` is the sea's own level there.
ANCHORAGE = dict(at=(0, 30000, 0), size=2560, texels=1025, base=-90, height=330, bay=520, rim=1180, mouth=(0.62, 0.78), ship=(0, 0, 0),
                 stacks=[(-236, 150, 34, 30, 0), (-296, 96, 22, 19, 1), (212, -262, 40, 36, 2), (268, -300, 20, 15, 0), (-80, -372, 26, 24, 1), (318, 96, 18, 13, 2)],
                 buoys=[(96, 122), (-104, 96), (132, -84), (-128, -112), (30, 246)])


def worn(h, cell, amount, repose, sea, seed):
    """h after running water has worked on it (tools/wear-ground.mjs: the engine's land wear), or h itself where node is not to be had."""
    import subprocess, tempfile
    with tempfile.TemporaryDirectory() as d:
        src, dst = Path(d) / 'in.f32', Path(d) / 'out.f32'
        h.astype(np.float32).tofile(src)
        done = subprocess.run(['node', str(ROOT / 'tools/wear-ground.mjs'), str(src), str(dst), str(h.shape[0]), repr(cell), repr(amount), repr(repose), repr(sea), repr(seed)],
                              capture_output=True, text=True)
        if done.returncode != 0 or not dst.exists():
            print('wear-ground did not run, the ground is left unworn:', done.stderr.strip()[-400:])
            return h
        return np.fromfile(dst, np.float32).reshape(h.shape).astype(np.float64)


def anchorage_ground():
    """The ground under the anchorage and how far inland each texel is, over the whole square: heights in metres above the sea."""
    a = ANCHORAGE
    n = a['texels']
    axis = (np.arange(n) / (n - 1) - 0.5) * a['size']
    x, z = np.meshgrid(axis, axis)
    p = np.stack([x, z, np.zeros_like(x)], -1).astype(np.float64)
    wob = (fbm(p / 420 + 5.3, 71, 4) - 0.5) * 2
    r = np.hypot(x, z) * (1 + 0.16 * wob)
    # The way out to sea: toward `mouth`, a gap in the ring a little over a quarter of the way round.
    way = np.arctan2(z, x) - math.atan2(a['mouth'][1], a['mouth'][0])
    way = np.abs((way + np.pi) % (2 * np.pi) - np.pi)
    gap = 1 - sm(0.42, 0.95, way)
    inner = r - a['bay'] - gap * 900
    outer = (a['rim'] - r) * 0.8
    inland = np.minimum(inner, outer)
    # Under the water a shelf that falls away slowly from the beach, then the bay's floor; above it a beach, then hills.
    # No edge where the shelf meets the floor: seen through clear water a crease in the bed is a line drawn across the bay.
    # A foreshore first: a few metres deep a hundred and fifty out, which is where a swell breaks in rows (a wave breaks in water about
    # as deep as it is tall, so a steep beach has room for one breaker and a gentle one for a surf). Then the shelf falls to the bay.
    out = np.maximum(-inland, 0)
    shelf = -(4.2 * (1 - np.exp(-out / 70)) + 60 * np.tanh(np.maximum(out - 150, 0) * 0.16 / 60))
    # And a bar off the beach, as a beach the surf works on has: a bank of sand a hundred metres out, a metre and a half under the
    # water, with a trough inside it. The swell breaks on the bar, runs on over the trough as it reforms, and breaks again on the beach.
    shelf = shelf + 1.7 * np.exp(-((out - 100) / 20) ** 2)
    hills = 50 + 170 * fbm(p / 520 + 1.7, 83, 5, ridged=True) ** 1.6
    rough = (fbm(p / 60 + 9.1, 97, 4) - 0.5) * 9
    land = 0.07 * np.minimum(np.maximum(inland, 0), 90) + sm(40, 420, inland) * hills + sm(30, 120, inland) * rough
    h = np.where(inland < 0, shelf, land)
    # Then the weather has it: the engine's own wear (tools/wear-ground.mjs) sends the island's water down it, which cuts valleys
    # where it gathers and lays their sides back. Hills made of noise alone are lumps; a hill water has run off has spurs and
    # gullies, and they all lead down to the shore. What is under the sea is not touched.
    h = worn(h, a['size'] / (n - 1), amount=0.7, repose=34, sea=0.0, seed=11)
    # The stacks: stumps of rock standing out of the bay, which the rocks themselves are set on.
    for sx, sz, radius, top, _ in a['stacks']:
        d = np.hypot(x - sx, z - sz) / radius
        # A stump that spreads as it goes down, its foot lost in the bed.
        stump = top * 0.55 * (1 - sm(0.25, 1.4, d)) + shelf * sm(0.5, 4.5, d)
        h = np.where(d < 4.5, np.maximum(h, stump), h)
    return x, z, h.astype(np.float64), inland


def make_anchorage():
    a = ANCHORAGE
    out = ROOT / 'assets/anchorage'
    out.mkdir(parents=True, exist_ok=True)
    x, z, h, inland = anchorage_ground()
    n = a['texels']
    # Height in sixteen bits, the high eight in red and the low in green (Terrain heightmapFormat 1).
    q = np.clip(np.round((h - a['base']) / a['height'] * 65535), 0, 65535).astype(np.uint32)
    image = np.zeros((n, n, 4), np.uint8)
    image[..., 0] = q >> 8
    image[..., 1] = q & 255
    image[..., 3] = 255
    Image.fromarray(image, 'RGBA').save(out / 'height.png', optimize=True)
    stamp(out / 'height.png', 'texture', {'use': 'data'})
    # The paint, a weight to each layer in the order the Terrain names them: grass, sand, scrub, rock.
    cell = a['size'] / (n - 1)
    gz, gx = np.gradient(h, cell)
    slope = np.hypot(gx, gz)
    p = np.stack([x, z, np.zeros_like(x)], -1)
    patch = fbm(p / 90 + 2.2, 113, 4)
    # Water has steepened the hills: what was rock on a slope of noise is turf on a worn one, and rock where it is steeper still.
    rock = sm(0.78, 1.25, slope + (patch - 0.5) * 0.35)
    sand = (1 - sm(3.5, 9, h + (patch - 0.5) * 5)) * (1 - rock * sm(-2, 3, h))
    scrub = sm(60, 150, h + (patch - 0.5) * 90) * (1 - rock) * (1 - sand)
    grass = np.clip(1 - rock - sand - scrub, 0, 1)
    w = np.stack([grass, sand, scrub, rock * (1 - sand)], -1)
    w = w / np.maximum(w.sum(-1, keepdims=True), 1e-6)
    Image.fromarray(np.round(w * 255).astype(np.uint8), 'RGBA').save(out / 'splat.png', optimize=True)
    stamp(out / 'splat.png', 'texture', {'use': 'data'})
    # The ground's grain is the planets' own four grey pictures, tinted here.
    # Each repeats every few metres: the pictures are 256 across, and over eighteen metres a grain of sand was seven centimetres wide,
    # a blur underfoot. The material's own breaking of the repeat and its wash of light and dark keep a hillside from showing the tile.
    for name, picture, tile, tint, rough in [('grass', 'grass', 7, [0.4, 0.52, 0.22], 0.95), ('sand', 'soil', 5, [0.95, 0.85, 0.63], 0.88),
                                             ('scrub', 'grass', 11, [0.22, 0.33, 0.15], 0.95), ('rock', 'rock', 9, [0.5, 0.46, 0.41], 0.82)]:
        path = out / f'{name}.esterrainlayer'
        path.write_text(json.dumps({'albedo': f'assets/ground/{picture}.png', 'tile': tile, 'tint': tint, 'roughness': rough, 'normalStrength': 1, 'heightBlend': 0.2}, indent=2) + '\n')
        stamp(path, 'terrain-layer')
    ground = {'version': '1.0', 'type': 'material', 'shader': 'builtin:terrain-layers', 'blendMode': 0, 'depthTest': True, 'depthWrite': True, 'cull': 0,
              'properties': {'u_macroVariation': 0.6, 'u_sharpness': 1.4, 'u_blendNoise': 0.6, 'u_heightBlend': 0.8, 'u_antiTile': 0.85, 'u_wetLevel': a['at'][1], 'u_wetBand': 0.35}}
    (out / 'ground.esmaterial').write_text(json.dumps(ground, indent=2) + '\n')
    stamp(out / 'ground.esmaterial', 'material')
    # The sea's look, in metres: the fine ripples that carry the sun's glitter, the foam's width, and how soon the bottom is lost.
    # A little clearer than the engine's coastal water (0.6 a metre): the bed shows through the shallows, the bay is deep blue,
    # and under the surface there is light enough to see her keel by. Much clearer and the whole bed of the bay shows from above.
    water = {'version': '1.0', 'type': 'material', 'shader': 'builtin:water', 'blendMode': 0, 'depthTest': True, 'depthWrite': True, 'cull': 0,
             'properties': {'u_density': 0.35, 'u_rippleLength': 5, 'u_rippleStrength': 0.22, 'u_distortionRange': 6, 'u_refractionStrength': 0.6, 'u_edgeSoftness': 0.6,
                            'u_foamWidth': 2.4, 'u_foamCrest': 0.45, 'u_fallbackDepth': 60, 'u_causticScale': 7, 'u_roughness': 0.05,
                            'u_detailMap': 'assets/anchorage/detail.png', 'u_detailTile0': 9, 'u_detailTile1': 21, 'u_detailStrength0': 1.0, 'u_detailStrength1': 1.4,
                            'u_detailFlow0': {'x': 0.22, 'y': 0.07}, 'u_detailFlow1': {'x': -0.26, 'y': 0.4}}}
    (out / 'water.esmaterial').write_text(json.dumps(water, indent=2) + '\n')
    stamp(out / 'water.esmaterial', 'material')
    # The two tiled ripple normals the water's glitter is made of: the engine's own picture, from its terrain and water example.
    detail = REPO / 'examples/terrain-water/assets/water/detail.png'
    if detail.exists():
        (out / 'detail.png').write_bytes(detail.read_bytes())
    stamp(out / 'detail.png', 'texture', {'maxSize': 1024, 'compress': 'none', 'mipmaps': True, 'filterMode': 'linear', 'wrapMode': 'repeat', 'sRGB': False})
    # What the script needs to know of the place (src/anchorageShape.ts): where it is, and the ground under each thing that stands in it.
    at = lambda px, pz: float(h[int(round((pz / a['size'] + 0.5) * (n - 1))), int(round((px / a['size'] + 0.5) * (n - 1)))])
    # Where the beach is, on the side the swell runs up: out from the middle of the bay to where the ground comes out of the sea.
    way = (-0.86, -0.5)
    reach = next(r for r in range(200, 1200, 2) if at(way[0] * r, way[1] * r) > 0)
    beach = [round(way[0] * reach, 1), round(way[1] * reach, 1)]
    lines = ['// Written by tools/generate.py (ANCHORAGE): the sea anchorage as the scene has it.',
             'export const ANCHORAGE_SHAPE = {',
             '    at: [%s, %s, %s],' % a['at'],
             '    size: %s,' % a['size'],
             '    buoys: %s,' % json.dumps([[bx, bz] for bx, bz in a['buoys']]),
             '    beach: %s,' % json.dumps(beach),
             '    stacks: %s,' % json.dumps([[sx, round(at(sx, sz), 2), sz, top] for sx, sz, _, top, _ in a['stacks']]),
             '} as const;', '']
    (ROOT / 'src/anchorageShape.ts').write_text('\n'.join(lines))


# The models that are one length of a larger one, built by its steps with what they lack left out.
PARTS = ('frigate', 'frigate-aft')


# A mini-game is a phone: its package and its video memory are small. The frigate fills the picture and keeps her maps as
# they are made (at half the size her plating goes soft on a phone's own screen); the station is come up to when she docks;
# the rest is seen from far off.
PHONES = ('wechat', 'douyin', 'kuaishou', 'bilibili')
PHONE_MAP = {'station': 1024}
PHONE_MAP_ELSE = 512
OWN_SIZE = ('frigate', 'turret', 'guns')


def phone_maps(path):
    model = re.sub(r'_(normal|color|surface|emissive|occlusion)$', '', path.stem)
    if model.startswith(OWN_SIZE):
        return {'overrides': {}}
    size = next((edge for name, edge in PHONE_MAP.items() if model.startswith(name)), PHONE_MAP_ELSE)
    return {'overrides': {platform: {'enabled': True, 'maxSize': size} for platform in PHONES}}


def make_models():
    sources = {'frigate': ship_source('fore'), 'frigate-aft': ship_source('aft'), 'turret': turret_source(), 'guns': guns_source(), 'raider': raider_source(), 'gate': gate_source(), 'gate-arc': gate_arc_source(),
               'station': station_source(), 'station-tower': station_tower_source(), 'station-wing': station_wing_source(False), 'station-bay': station_wing_source(True), **SMALL}
    for name, source in sources.items():
        if MODELS_ONLY and name not in MODELS_ONLY:
            continue
        path = MODELS / f'{name}.esmodel'
        # A model that is one length of a larger one is built by the larger one's steps, and some of them are for parts it does not
        # have (a nozzle on the fore length). The bake names the first such step and stops; it is left out and the bake asked again,
        # until every step that is left has something to work on. Only such a refusal is passed over: anything else stops this.
        crashes = 0
        for _ in range(400):
            path.write_text(json.dumps(source, indent=1) + '\n')
            made = subprocess.run(['node', str(CLI), 'bake-model', str(path)], cwd=REPO, capture_output=True, text=True)
            if made.returncode == 0:
                break
            said = made.stdout + made.stderr
            unused = re.search(r'bake-model: step (\d+) \((\w+)\): `faces` .* matched no face', said)
            if not unused:
                # The baker itself falls over now and then, with nothing wrong with the model: it is asked again a few times.
                crashes = crashes + 1 if 'bake-model:' not in said else 99
                if crashes > 4:
                    raise SystemExit(f'{name}: {said.strip()[-1200:]}')
                continue
            if name not in PARTS:
                raise SystemExit(f'{name}: {said.strip()[-1200:]}')
            at = int(unused.group(1))
            # The bake counts steps from nought. A step that marks a stage is never one of these: it is the cut itself.
            if source['steps'][at]['op'] != unused.group(2) or 'id' in source['steps'][at]:
                raise SystemExit(f'{name}: the bake refused step {at}, which is not one that can be left out: {said.strip()[-400:]}')
            del source['steps'][at]
        else:
            raise SystemExit(f'{name}: still steps with nothing to work on after 400 tries')
    for path in sorted(MODELS.iterdir()):
        if path.suffix != '.meta':
            stamp(path, None, {'bake': 'load'} if path.suffix == '.esmodel' else phone_maps(path) if path.suffix == '.png' else None)


def make_materials():
    docs = {
        'world-air': {'version': '1.0', 'type': 'material', 'shader': 'atmosphere.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 1,
                      'properties': {'u_rim': dict(zip('rgb', HOME['rim']), a=1), 'u_power': HOME['rimPower'], 'u_strength': HOME['rimStrength'], 'u_sun': [-c for c in HOME['sun']]}},
        'world-ring': {'version': '1.0', 'type': 'material', 'shader': 'ring.esshader', 'blendMode': 0, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                       'properties': {'u_bright': {'r': 0.84, 'g': 0.9, 'b': 0.95, 'a': 1}, 'u_dim': {'r': 0.42, 'g': 0.5, 'b': 0.6, 'a': 1}, 'u_strength': 0.9, 'u_inner': HOME['ring']['inner'] / HOME['ring']['outer'],
                                      'u_planet': 1 / HOME['ring']['outer'], 'u_sun': ring_sun(HOME)}},
        'world-planet': {'version': '1.0', 'type': 'material', 'shader': 'planet.esshader', 'blendMode': 9, 'depthTest': True, 'depthWrite': True, 'cull': 1,
                         'switches': {'PLANET_GIANT': True},
                         'properties': {'u_sun': [-c for c in HOME['sun']], 'u_sunColor': dict(zip('rgb', HOME['sunColor']), a=1), 'u_power': HOME['sunPower'], 'u_night': 0.012}},
        'shield': {'version': '1.0', 'type': 'material', 'shader': 'shield.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                   'properties': {'u_tint': {'r': 0.35, 'g': 0.7, 'b': 1.0, 'a': 1}, 'u_hot': {'r': 0.85, 'g': 0.95, 'b': 1.0, 'a': 1}, 'u_strength': 1.7, 'u_glow': 0, 'u_hit': [0, 0, 1]}},
        'plume-raider': {'version': '1.0', 'type': 'material', 'shader': 'plume.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                         'properties': {'u_core': {'r': 1.0, 'g': 0.8, 'b': 0.5, 'a': 1}, 'u_edge': {'r': 1.0, 'g': 0.25, 'b': 0.04, 'a': 1}, 'u_strength': 3.2, 'u_length': 11,
                                        'u_falloff': 1.8, 'u_fade': 2.0, 'u_diamonds': 4, 'u_knots': 1.0, 'u_flicker': 0.14}},
        'warp': {'version': '1.0', 'type': 'material', 'shader': 'warp.esshader', 'blendMode': 0, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                 'properties': {'u_core': {'r': 0.8, 'g': 0.93, 'b': 1.0, 'a': 1}, 'u_edge': {'r': 0.1, 'g': 0.3, 'b': 1.0, 'a': 1}, 'u_strength': 1, 'u_cover': 0, 'u_travel': 0, 'u_flash': 0, 'u_half': WARP['half']}},
        'entry': {'version': '1.0', 'type': 'material', 'shader': 'entry.esshader', 'blendMode': 0, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                  'properties': {'u_hot': {'r': 1.0, 'g': 0.9, 'b': 0.7, 'a': 1}, 'u_ember': {'r': 1.0, 'g': 0.3, 'b': 0.05, 'a': 1}, 'u_mist': {'r': 0.9, 'g': 0.94, 'b': 1.0, 'a': 1},
                                 'u_heat': 0, 'u_cloud': 0, 'u_travel': 0, 'u_glow': 2.4, 'u_half': WARP['half'],
                                 'u_eye': [0, 40, -160], 'u_look': [0, 0, 1], 'u_hull': [42, 56, 76], 'u_hullAt': [0, 10, 2], 'u_near': 1, 'u_far': 30000}},
        'plume': {'version': '1.0', 'type': 'material', 'shader': 'plume.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                  'properties': {'u_core': {'r': 0.25, 'g': 0.5, 'b': 1.0, 'a': 1}, 'u_edge': {'r': 0.03, 'g': 0.14, 'b': 0.7, 'a': 1}, 'u_strength': 1.2, 'u_length': 11,
                                 'u_falloff': 2.6, 'u_fade': 1.6, 'u_diamonds': 0, 'u_knots': 0, 'u_flicker': 0.08}},
        'jet': {'version': '1.0', 'type': 'material', 'shader': 'jet.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                'properties': {'u_tint': {'r': 0.92, 'g': 0.95, 'b': 1.0, 'a': 1}, 'u_strength': 3.2, 'u_length': 5, 'u_fade': 1.6, 'u_streaks': 7, 'u_rush': 9}},
        'particle-soft': {'version': '1.0', 'type': 'material', 'shader': 'builtin:particle', 'blendMode': 1, 'depthTest': True, 'depthWrite': False, 'cull': 0, 'properties': {'u_softness': 1.5}},
        'particle-smoke': {'version': '1.0', 'type': 'material', 'shader': 'builtin:particle', 'blendMode': 0, 'depthTest': True, 'depthWrite': False, 'cull': 0, 'properties': {'u_softness': 2.5}},
        'particle-blast': {'version': '1.0', 'type': 'material', 'shader': 'builtin:distortion', 'blendMode': 0, 'depthTest': True, 'depthWrite': False, 'cull': 0, 'properties': {'u_strength': 0.03, 'u_radial': 1, 'u_dispersion': 0.2}},
        'particle-fire': {'version': '1.0', 'type': 'material', 'shader': 'builtin:particle', 'blendMode': 1, 'depthTest': True, 'depthWrite': False, 'cull': 0, 'properties': {'u_softness': 1.0, 'u_erosion': 0.75, 'u_erosionEdge': 0.25}},
        'particle-hard': {'version': '1.0', 'type': 'material', 'shader': 'builtin:particle', 'blendMode': 1, 'depthTest': True, 'depthWrite': False, 'cull': 0, 'properties': {'u_softness': 0.3}},
        'particle-streak': {'version': '1.0', 'type': 'material', 'shader': 'streak.esshader', 'blendMode': 1, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                            'properties': {'u_near': 36, 'u_clear': 90, 'u_far': 700}},
        'plume-core': {'version': '1.0', 'type': 'material', 'shader': 'plume.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                       'properties': {'u_core': {'r': 0.9, 'g': 0.97, 'b': 1.0, 'a': 1}, 'u_edge': {'r': 0.2, 'g': 0.55, 'b': 1.0, 'a': 1}, 'u_strength': 5, 'u_length': 11,
                                      'u_falloff': 1.3, 'u_fade': 2.4, 'u_diamonds': 5, 'u_knots': 1.4, 'u_flicker': 0.14}},
        'gatefield': {'version': '1.0', 'type': 'material', 'shader': 'gatefield.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 0,
                      'properties': {'u_core': {'r': 0.7, 'g': 0.9, 'b': 1.0, 'a': 1}, 'u_edge': {'r': 0.08, 'g': 0.3, 'b': 1.0, 'a': 1}, 'u_strength': 0.45, 'u_swirl': 1, 'u_front': 4, 'u_burst': 0}},
        **{f'flare-{name}': {'version': '1.0', 'type': 'material', 'shader': 'flare.esshader', 'blendMode': 5, 'depthTest': True, 'depthWrite': False, 'cull': 1,
                             'properties': {'u_tint': {'r': tint[0], 'g': tint[1], 'b': tint[2], 'a': 1}, 'u_strength': 9, 'u_falloff': 2.2}}
           for name, tint in FLARES.items()},
    }
    for name, doc in docs.items():
        path = MAT / f'{name}.esmaterial'
        path.write_text(json.dumps(doc, indent=2) + '\n')
        stamp(path, 'material')
    for name in ('atmosphere', 'plume', 'gatefield', 'flare', 'jet', 'ring', 'warp', 'entry', 'planet', 'shield', 'streak'):
        stamp(MAT / f'{name}.esshader', 'shader')
    stamp(ROOT / 'assets/fx/puff.esimage', 'imageSource')
    for hull in (MODELS / f'{name}.esmaterial' for name in ('frigate', 'frigate-aft', 'turret', 'guns')):
        if not hull.exists():
            continue
        doc = json.loads(hull.read_text())
        doc['properties'].update({'u_detailMap': SHIP_DETAIL['texture'], 'u_detailSize': SHIP_DETAIL['size'], 'u_detailStrength': SHIP_DETAIL['strength'], 'u_detailBump': SHIP_DETAIL['bump']})
        doc['properties'].update({'u_clearcoat': SHIP_COAT[0], 'u_clearcoatRoughness': SHIP_COAT[1]})
        hull.write_text(json.dumps(doc, indent=2) + '\n')


def frame(eye, target):
    f = [t - e for e, t in zip(eye, target)]
    l = math.sqrt(sum(x * x for x in f))
    f = [x / l for x in f]
    up = (0, 0, 1) if abs(f[1]) > 0.99 else (0, 1, 0)
    r = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]
    l = math.sqrt(sum(x * x for x in r))
    r = [x / l for x in r]
    u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]
    return r, u, f


def ring_sun(sys):
    r, u, f = frame((0, 0, 0), sys['ring']['normal'])
    to = [-c for c in sys['sun']]
    l = math.sqrt(sum(c * c for c in to))
    return [sum(a * b for a, b in zip(to, axis)) / l for axis in (r, u, [-c for c in f])]


def look(eye, target):
    f = [t - e for e, t in zip(eye, target)]
    l = math.sqrt(sum(x * x for x in f))
    f = [x / l for x in f]
    up = (0, 0, 1) if abs(f[1]) > 0.99 else (0, 1, 0)
    r = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]
    l = math.sqrt(sum(x * x for x in r))
    r = [x / l for x in r]
    u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]
    m = [[r[0], u[0], -f[0]], [r[1], u[1], -f[1]], [r[2], u[2], -f[2]]]
    t = m[0][0] + m[1][1] + m[2][2]
    if t > 0:
        s = math.sqrt(t + 1) * 2
        return {'x': (m[2][1] - m[1][2]) / s, 'y': (m[0][2] - m[2][0]) / s, 'z': (m[1][0] - m[0][1]) / s, 'w': s / 4}
    if m[0][0] > m[1][1] and m[0][0] > m[2][2]:
        s = math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2
        return {'x': s / 4, 'y': (m[0][1] + m[1][0]) / s, 'z': (m[0][2] + m[2][0]) / s, 'w': (m[2][1] - m[1][2]) / s}
    if m[1][1] > m[2][2]:
        s = math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2
        return {'x': (m[0][1] + m[1][0]) / s, 'y': s / 4, 'z': (m[1][2] + m[2][1]) / s, 'w': (m[0][2] - m[2][0]) / s}
    s = math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2
    return {'x': (m[0][2] + m[2][0]) / s, 'y': (m[1][2] + m[2][1]) / s, 'z': s / 4, 'w': (m[1][0] - m[0][1]) / s}


def make_scene():
    entities = []

    def v3(p):
        return {'x': p[0], 'y': p[1], 'z': p[2]}

    def add(name, components, parent=None):
        entity = {'id': len(entities), 'name': name, 'parent': parent, 'children': [], 'visible': True, 'components': components}
        entities.append(entity)
        if parent is not None:
            entities[parent]['children'].append(entity['id'])
        return entity['id']

    def transform(at=(0, 0, 0), rotation=None, scale=None):
        data = {'position': v3(at)}
        if rotation:
            data['rotation'] = rotation
        if scale:
            data['scale'] = v3(scale)
        return {'type': 'Transform', 'data': data}

    def mesh(mesh, material=None, texture=None, lit=True, opaque=True, cull=True, shadows=True, layer=None):
        layer = layer if layer is not None else LAYERS['far'] if opaque else LAYERS['fx']
        data = {'mesh': f'assets/models/{mesh}.esmesh', 'color': {'r': 1, 'g': 1, 'b': 1, 'a': 1}, 'enabled': True, 'lit': lit, 'opaque': opaque, 'cullBackfaces': cull, 'castShadows': shadows}
        if layer:
            data['layer'] = layer
        if material:
            data['material'] = material
        if texture:
            data['texture'] = texture
        return {'type': 'MeshRenderer', 'data': data}

    eye, target = (70, 14, 80), (0, 1, -6)
    home = HOME
    effects = [
        {'type': 'nebula', 'enabled': True, 'uniforms': {'u_turn': home['skyTurn'], 'u_gain': 1.0, 'u_intensity': 1.0, 'u_lightScene': 1}, 'colors': {'u_tint': dict(zip('rgb', home.get('skyVeil', (1, 1, 1))), a=1)}},
        {'type': 'starfield', 'enabled': True, 'uniforms': {'u_intensity': 1.0, 'u_density': 0.7, 'u_size': 1.0, 'u_band': 0.6, 'u_bandTilt': 25, 'u_bandTurn': 40, 'u_sunSize': 1.3, 'u_sunGlow': 1.0}},
        {'type': 'ssao', 'enabled': True, 'uniforms': {'u_radius': 4, 'u_intensity': 1.2, 'u_bias': 0.05, 'u_power': 1.6}},
        {'type': 'bloom', 'enabled': True, 'uniforms': {'u_threshold': 1.0, 'u_intensity': 0.8, 'u_radius': 1}},
        {'type': 'colorGrade', 'enabled': True, 'uniforms': {'u_exposure': -0.15, 'u_contrast': 1.1, 'u_saturation': 1.08}},
        {'type': 'sharpen', 'enabled': True, 'uniforms': {'u_intensity': 0.3, 'u_limit': 0.25}},
        {'type': 'filmGrain', 'enabled': True, 'uniforms': {'u_intensity': 0.06, 'u_size': 1.4, 'u_response': 0.8}},
        {'type': 'vignette', 'enabled': True, 'uniforms': {'u_intensity': 0.4, 'u_softness': 0.6}},
    ]
    add('Camera', [
        transform(eye, look(eye, target)),
        {'type': 'Camera', 'data': {'projectionType': 0, 'fov': 34, 'nearPlane': 1, 'farPlane': 30000, 'isActive': True, 'priority': 0, 'clearFlags': 3}},
        {'type': 'PostProcessVolume', 'data': {'isGlobal': True, 'weight': 1, 'priority': 0, 'effects': effects}},
    ])
    add('Sun', [transform((0, 0, 0), look((0, 0, 0), SUN)),
                {'type': 'Light', 'data': {'type': 1, 'color': dict(zip('rgb', home['sunColor']), a=1), 'intensity': home['sunPower'], 'enabled': True, 'meshShadows': True, 'shadowDistance': 260, 'sourceAngle': 0}}])
    add('Sky', [transform(), {'type': 'Light', 'data': {'type': 2, 'color': {'r': 1, 'g': 1, 'b': 1, 'a': 1}, 'intensity': 1.5, 'enabled': True, 'reflectionScale': 2.6, 'reflectionSaturation': 0.7}}])
    add('PlanetShine', [transform((0, 0, 0), look((0, 0, 0), [-c for c in home['at']])),
                        {'type': 'Light', 'data': {'type': 1, 'color': dict(zip('rgb', home['shineColor']), a=1), 'intensity': home['shinePower'], 'enabled': True, 'meshShadows': False}}])
    add('Rim', [transform((0, 0, 0), look((0, 0, 0), (0.55, 0.2, 0.8))),
                {'type': 'Light', 'data': {'type': 1, 'color': {'r': 0.62, 'g': 0.74, 'b': 1.0, 'a': 1}, 'intensity': 0.26, 'enabled': True, 'meshShadows': False}}])
    ship = add('Ship', [transform()])
    hull = add('Hull', [transform(), mesh('frigate', 'assets/models/frigate.esmaterial', 'assets/models/frigate_color.png')], ship)
    # Her after length, a child of the fore one so that whatever places, hides or copies the hull takes both.
    add('HullAft', [transform(), mesh('frigate-aft', 'assets/models/frigate-aft.esmaterial', 'assets/models/frigate-aft_color.png')], hull)
    for name, at, wide, long in [('PlumeL', (4.5, 0, -47.6), 4.0, 2.3), ('PlumeR', (-4.5, 0, -47.6), 4.0, 2.3), ('PlumeNL', (17, -1, -48.7), 3.0, 1.7), ('PlumeNR', (-17, -1, -48.7), 3.0, 1.7)]:
        sheath = add(name, [transform(at, None, (wide, wide, long)), mesh('plume', 'assets/materials/plume.esmaterial', None, False, False, False, False)], ship)
        add(name + 'Core', [transform((0, 0, 0.15), None, (0.42, 0.42, 0.78)), mesh('plume', 'assets/materials/plume-core.esmaterial', None, False, False, False, False)], sheath)
    for name, at in [('EngineGlowL', (4.5, 0, -52)), ('EngineGlowR', (-4.5, 0, -52)), ('EngineGlowNL', (17, -1, -52)), ('EngineGlowNR', (-17, -1, -52))]:
        add(name, [transform(at), {'type': 'Light', 'data': {'type': 0, 'color': {'r': 0.6, 'g': 0.75, 'b': 1.0, 'a': 1}, 'intensity': 0.4, 'radius': 14, 'enabled': True, 'meshShadows': False}}], ship)
    for name, at, way in JETS:
        add(f'Jet{name}', [transform(tuple(a + w * 0.9 for a, w in zip(at, way)), look((0, 0, 0), way), (0.001,) * 3), mesh('jet', 'assets/materials/jet.esmaterial', None, False, False, False, False)], ship)
        add(f'Jet{name}Gas', [transform(tuple(a + w * 0.9 for a, w in zip(at, way)), aim_y(way)), emitter(**GAS)], ship)
    add('Shield', [transform(SHIELD['at'], None, (0.001,) * 3), mesh('shield', 'assets/materials/shield.esmaterial', None, False, False, False, False)], ship)
    for i in range(RAIDERS):
        raider = add(f'Raider{i}', [transform((PARKED[0] + i * 400, PARKED[1], PARKED[2]))])
        add(f'Raider{i}Hull', [transform(), mesh('raider', 'assets/models/raider.esmaterial', 'assets/models/raider_color.png', True, True, True, False)], raider)
        for side, x in (('L', 6.0), ('R', -6.0)):
            add(f'Raider{i}Plume{side}', [transform((x, 0.5, -23.9), None, (1.75, 1.75, 1.3)), mesh('plume', 'assets/materials/plume-raider.esmaterial', None, False, False, False, False)], raider)
        add(f'Raider{i}Glow', [transform((0, 0.5, -27)), {'type': 'Light', 'data': {'type': 0, 'color': {'r': 1.0, 'g': 0.5, 'b': 0.2, 'a': 1}, 'intensity': 0.6, 'radius': 16, 'enabled': True, 'meshShadows': False}}], raider)
        add(f'Raider{i}Smoke', [transform((0, 1, -8)), emitter(**{**SMOKE, 'maxParticles': 120, 'lifetimeMin': 0.9, 'lifetimeMax': 1.8})], raider)
    for i in range(FOE_BOLTS):
        add(f'FoeBolt{i}', [transform(PARKED, None, (0.001,) * 3), mesh('flare', 'assets/materials/flare-red.esmaterial', None, False, False, True, False)])
    add('FoeFire', [transform(), emitter(**{**IMPACT_FIRE, 'maxParticles': 400, 'shapeRadius': 6, 'speedMax': 90, 'lifetimeMax': 0.9, 'endSizeMin': 14, 'endSizeMax': 30})])
    add('FoeSparks', [transform(), emitter(**{**SPARKS, 'maxParticles': 700})])
    add('FoeSmoke', [transform(), emitter(**{**SMOKE, 'maxParticles': 300, 'shapeRadius': 8, 'lifetimeMax': 2.4})])
    add('FoeBlast', [transform(), emitter(**BLAST)])
    add('FoeFlash', [transform(PARKED), {'type': 'Light', 'data': {'type': 0, 'color': {'r': 1.0, 'g': 0.6, 'b': 0.25, 'a': 1}, 'intensity': 0, 'radius': 420, 'enabled': True, 'meshShadows': False}}])
    add('HullSparks', [transform(), emitter(**SPARKS)])
    add('HullDust', [transform(), emitter(**SMOKE)])
    add('GunSparks', [transform(), emitter(**SPARKS)])
    add('GunSmoke', [transform(), emitter(**SMOKE)])
    add('GunBlast', [transform(), emitter(**BLAST)])
    add('GunTracer', [transform(), emitter(**TRACER)])
    add('GunImpact', [transform(), emitter(**IMPACT_FIRE)])
    flip = {'x': 0, 'y': 0, 'z': 1, 'w': 0}
    for key, x, z, side in TURRETS:
        seat = (x, mount_height(x, z, side) + TURRET_SEAT * side, z)
        turret = add(f'Turret{key}', [transform(seat, flip if side < 0 else None, (TURRET_SCALE,) * 3), mesh('turret', 'assets/models/turret.esmaterial', 'assets/models/turret_color.png')], ship)
        guns = add(f'Guns{key}', [transform(TRUNNION), mesh('guns', 'assets/models/guns.esmaterial', 'assets/models/guns_color.png')], turret)
        flash = add(f'Muzzle{key}', [transform((0, 0, MUZZLE + 0.5), None, (0.001,) * 3), mesh('flare', 'assets/materials/flare-bolt.esmaterial', None, False, False, True, False)], guns)
        add(f'Muzzle{key}Light', [transform(), {'type': 'Light', 'data': {'type': 0, 'color': dict(zip('rgb', FLARES['bolt']), a=1), 'intensity': 0, 'radius': 80, 'enabled': True, 'meshShadows': False}}], flash)
        add(f'Muzzle{key}Fire', [transform((0, 0, MUZZLE), aim_y((0, 0, 1))), emitter(**MUZZLE_FIRE)], guns)
        add(f'Muzzle{key}Smoke', [transform((0, 0, MUZZLE), aim_y((0, 0, 1))), emitter(**MUZZLE_SMOKE)], guns)
    for i in range(SHELLS):
        add(f'Shell{i}', [transform((0, -50000, 0), None, (0.001,) * 3), mesh('flare', 'assets/materials/flare-bolt.esmaterial', None, False, False, True, False)])
    for i in range(IMPACTS):
        burst = add(f'Impact{i}', [transform((0, -50000, 0), None, (0.001,) * 3), mesh('flare', 'assets/materials/flare-bolt.esmaterial', None, False, False, True, False)])
        add(f'Impact{i}Light', [transform(), {'type': 'Light', 'data': {'type': 0, 'color': dict(zip('rgb', FLARES['bolt']), a=1), 'intensity': 0, 'radius': 180, 'enabled': True, 'meshShadows': False}}], burst)
    for name, at, tint, size in STROBES:
        lamp = add(name, [transform(at, None, (size,) * 3), mesh('flare', f'assets/materials/flare-{tint}.esmaterial', None, False, False, True, False)], ship)
        add(name + 'Light', [transform(), {'type': 'Light', 'data': {'type': 0, 'color': dict(zip('rgb', FLARES[tint]), a=1), 'intensity': 0.5, 'radius': 9, 'enabled': True, 'meshShadows': False}}], lamp)
    add('Warp', [transform((0, 0, 0), None, (0.001,) * 3), mesh('warp', 'assets/materials/warp.esmaterial', None, False, False, False, False, LAYERS['tunnel'])], ship)
    # The dry dock (src/showroom.ts), far above the field: the hall in its five parts, a frigate lying in it, its lamps, and what
    # the picture is given only while the camera is inside. It is switched off as a whole until she is shown there.
    h = HANGAR
    mid = (h['mouth'] + h['back']) / 2
    part = lambda name: mesh(name, f'assets/models/{name}.esmaterial', f'assets/models/{name}_color.png')
    dock = add('Hangar', [transform(h['at'])])
    add('HangarWallStarboard', [transform((h['half'], 0, mid)), part('hangar-wall')], dock)
    add('HangarWallPort', [transform((-h['half'], 0, mid), {'x': 0, 'y': 1, 'z': 0, 'w': 0}), part('hangar-wall')], dock)
    add('HangarRoof', [transform((0, h['roof'], mid)), part('hangar-roof')], dock)
    add('HangarBack', [transform((0, 0, h['back'])), part('hangar-back')], dock)
    # The deck is a mirror: what stands on it is drawn again from under it (a planar reflection), which a polished floor among
    # pylons and stores wants; rays through the screen's own depth lose themselves behind every one of them.
    add('HangarDeck', [transform((0, h['floor'], mid)), part('hangar-deck'),
                       {'type': 'PlanarReflection', 'data': {'axis': 1, 'clipOffset': 0.05, 'quality': 1, 'resolutionScale': 1, 'maxSize': 2048, 'update': 0, 'enabled': True}}], dock)
    add('HangarGear', [transform(), part('hangar-gear')], dock)
    add('HangarCase', [transform(), mesh('hangar-case', 'assets/models/hangar-case.esmaterial')], dock)
    berth = add('HangarShip', [transform()], dock)
    lying = add('HangarHull', [transform(), mesh('frigate', 'assets/models/frigate.esmaterial', 'assets/models/frigate_color.png')], berth)
    add('HangarHullAft', [transform(), mesh('frigate-aft', 'assets/models/frigate-aft.esmaterial', 'assets/models/frigate-aft_color.png')], lying)
    for key, x, z, side in TURRETS:
        seat = (x, mount_height(x, z, side) + TURRET_SEAT * side, z)
        seated = add(f'HangarTurret{key}', [transform(seat, {'x': 0, 'y': 0, 'z': 1, 'w': 0} if side < 0 else None, (TURRET_SCALE,) * 3), mesh('turret', 'assets/models/turret.esmaterial', 'assets/models/turret_color.png')], berth)
        add(f'HangarGuns{key}', [transform(TRUNNION), mesh('guns', 'assets/models/guns.esmaterial', 'assets/models/guns_color.png')], seated)
    lamp = lambda color, power, reach, shadows=False: {'type': 'Light', 'data': {'type': 0, 'color': dict(zip('rgb', color), a=1), 'intensity': power, 'radius': reach, 'enabled': True, 'meshShadows': shadows}}
    # A lamp under each housing of the roof (the two over her midships cast her shadow), and a dimmer one under each walkway.
    for i, (x, z) in enumerate([(x, mid + z) for z in (-56, 0, 56) for x in (-20, 20)]):
        add(f'HangarLamp{i}', [transform((x, h['roof'] - 9, z)), lamp((1.0, 0.9, 0.74), 0.1, 90, (i % 2 == 0) == (z == mid))], dock)
    # Under the starboard walkway only: the port side of the hall is left to what the sun and the deck send it.
    for i, (x, z) in enumerate([(h['half'] - 5, mid + z) for z in (-42, 14, 70)]):
        add(f'HangarWalkLamp{i}', [transform((x, 9.5, z)), lamp((1.0, 0.82, 0.6), 0.1, 32)], dock)
    for i, x in enumerate((-36.5, 36.5)):
        add(f'HangarBeacon{i}', [transform((x, 24, h['mouth'] - 7)), lamp((1.0, 0.42, 0.06), 0, 70)], dock)
        add(f'HangarBeaconGlass{i}', [transform((x, 24, h['mouth'] - 5.6), None, (1.5, 1.5, 1.5)), mesh('flare', 'assets/materials/flare-bolt.esmaterial', None, False, False, True, False)], dock)
    add('HangarWorkLight', [transform((0, -2, -58)), lamp((0.42, 0.66, 1.0), 0.3, 48)], dock)
    add('HangarLook', [transform((0, (h['roof'] + h['floor']) / 2, mid)), {'type': 'PostProcessVolume', 'data': {
        'isGlobal': False, 'shape': 'box', 'size': v3((h['half'] + 30, (h['roof'] - h['floor']) / 2 + 30, (h['mouth'] - h['back']) / 2 + 160)), 'blendDistance': 0, 'weight': 1, 'priority': 10,
        'effects': [
            {'type': 'contactShadows', 'enabled': True, 'uniforms': {'u_intensity': 0.7, 'u_length': 10, 'u_thickness': 2, 'u_fadeStart': 300, 'u_fadeEnd': 600}},
            {'type': 'ssgi', 'enabled': True, 'uniforms': {'u_intensity': 1.6, 'u_radius': 90, 'u_thickness': 8, 'u_maxBounce': 4}},
            {'type': 'localExposure', 'enabled': True, 'uniforms': {'u_highlightContrast': 0.55, 'u_shadowContrast': 0.6, 'u_detail': 1.0}},
        ]}}], dock)
    # The sea anchorage (src/showroom.ts): the ground, the sea over it, a frigate at anchor, buoys and the rocks on their stumps.
    # Each is switched off until she is shown there; the ground and the water stand in the scene by themselves, where the
    # engine looks for them.
    a = ANCHORAGE
    sea = a['at']
    _, _, ground, _ = anchorage_ground()
    under = lambda px, pz: float(ground[int(round((pz / a['size'] + 0.5) * (a['texels'] - 1))), int(round((px / a['size'] + 0.5) * (a['texels'] - 1)))])
    add('AnchorageGround', [transform((sea[0], sea[1] + a['base'], sea[2])), {'type': 'Terrain', 'data': {
        'sizeX': a['size'], 'sizeZ': a['size'], 'height': a['height'], 'cellSize': 4, 'detail': 1,
        'heightmap': 'assets/anchorage/height.png', 'heightmapFormat': 1, 'splatmap': 'assets/anchorage/splat.png', 'material': 'assets/anchorage/ground.esmaterial',
        'layers': [f'assets/anchorage/{name}.esterrainlayer' for name in ('grass', 'sand', 'scrub', 'rock')]}}])
    add('AnchorageWater', [transform((sea[0], 0, sea[2])), {'type': 'WaterZone', 'data': {
        'sizeX': a['size'], 'sizeZ': a['size'], 'resolution': 1024, 'material': 'assets/anchorage/water.esmaterial',
        'waveLength': 120, 'waveSpeed': 1, 'waveDirection': 232, 'surf': 1.3, 'surfLength': 24, 'cellSize': 0.25, 'cells': 64, 'rings': 10,
        'ripples': 128, 'rippleSize': 140, 'rippleSpeed': 7, 'rippleDamping': 0.25, 'foamFade': 0.4, 'spray': 1}}])
    add('AnchorageSea', [transform(sea), {'type': 'WaterBody', 'data': {'form': 0, 'waveHeight': 1.5, 'shoreWidth': 26}}])
    place = add('Anchorage', [transform(sea)])
    moored = add('AnchorageShip', [transform(a['ship'])], place)
    afloat = add('AnchorageHull', [transform(), mesh('frigate', 'assets/models/frigate.esmaterial', 'assets/models/frigate_color.png')], moored)
    add('AnchorageHullAft', [transform(), mesh('frigate-aft', 'assets/models/frigate-aft.esmaterial', 'assets/models/frigate-aft_color.png')], afloat)
    for key, x, z, side in TURRETS:
        seat = (x, mount_height(x, z, side) + TURRET_SEAT * side, z)
        seated = add(f'AnchorageTurret{key}', [transform(seat, {'x': 0, 'y': 0, 'z': 1, 'w': 0} if side < 0 else None, (TURRET_SCALE,) * 3), mesh('turret', 'assets/models/turret.esmaterial', 'assets/models/turret_color.png')], moored)
        add(f'AnchorageGuns{key}', [transform(TRUNNION), mesh('guns', 'assets/models/guns.esmaterial', 'assets/models/guns_color.png')], seated)
    for i, (bx, bz) in enumerate(a['buoys']):
        buoy = add(f'AnchorageBuoy{i}', [transform((bx, 0, bz)), mesh('buoy', 'assets/models/buoy.esmaterial')], place)
        add(f'AnchorageBuoyGlass{i}', [transform((0, 4.9, 0), None, (0.32,) * 3), mesh('flare', 'assets/materials/flare-bolt.esmaterial', None, False, False, True, False)], buoy)
        add(f'AnchorageBuoyLamp{i}', [transform((0, 5.0, 0)), {'type': 'Light', 'data': {'type': 0, 'color': {'r': 1.0, 'g': 0.42, 'b': 0.06, 'a': 1}, 'intensity': 0, 'radius': 40, 'enabled': True, 'meshShadows': False}}], buoy)
    # The spray's emitter, its cone turned to point up: it is fired where the breakers are, not from where it stands.
    stones = random.Random(211)
    for i, (sx, sz, radius, top, kind) in enumerate(a['stacks']):
        # Turned mostly about the upright, so a rock stands as tall as it was made.
        spin = [stones.gauss(0, 0.3), stones.gauss(0, 1), stones.gauss(0, 0.3), stones.gauss(0, 1)]
        norm = math.sqrt(sum(q * q for q in spin))
        rock = 'rock-' + 'abc'[kind]
        add(f'AnchorageStack{i}', [transform((sx, under(sx, sz) + top * 0.22, sz), {'x': spin[0] / norm, 'y': spin[1] / norm, 'z': spin[2] / norm, 'w': spin[3] / norm}, (radius * 0.62, top * 0.72, radius * 0.62)),
                                   mesh(rock, f'assets/models/{rock}.esmaterial', f'assets/models/{rock}_color.png')], place)
    add('GateFlash', [transform(), {'type': 'Light', 'data': {'type': 0, 'color': {'r': 0.55, 'g': 0.78, 'b': 1.0, 'a': 1}, 'intensity': 0, 'radius': 320, 'enabled': True, 'meshShadows': False}}])
    add('SpeedDust', [transform(), emitter(**SPEED_DUST)])
    rocks = random.Random(47)
    for placed in range(46):
        far = placed >= 40
        size = rocks.uniform(90, 240) if far else rocks.uniform(4, 11) * (1 + 3 * rocks.random() ** 4)
        clear = 600 if far else 300 + size * 9
        at = (0, 0, 0)
        while math.hypot(at[0], at[1]) < clear:
            reach = rocks.uniform(1500, 2600) if far else rocks.uniform(clear, clear + 800)
            turn, lift = rocks.uniform(0, 2 * math.pi), rocks.uniform(-0.5, 0.22)
            at = (math.cos(turn) * math.cos(lift) * reach, math.sin(lift) * reach - 40, math.sin(turn) * math.cos(lift) * reach)
        spin = [rocks.gauss(0, 1) for _ in range(4)]
        norm = math.sqrt(sum(q * q for q in spin))
        kind = 'rock-' + 'abc'[placed % 3]
        add(f'Rock{placed}', [transform(at, {'x': spin[0] / norm, 'y': spin[1] / norm, 'z': spin[2] / norm, 'w': spin[3] / norm}, (size,) * 3),
                              mesh(kind, f'assets/models/{kind}.esmaterial', f'assets/models/{kind}_color.png', True, True, True, False)])
    for name, at in [('GateA', (0, 14, 2600)), ('GateB', (0, -60000, 0))]:
        gate = add(name, [transform(at), mesh('gate', 'assets/models/gate.esmaterial', 'assets/models/gate_color.png', True, True, True, False)])
        add(name + 'Strobe', [transform((0, GATE_RADIUS + 96.5, 0), None, (2.6,) * 3), mesh('flare', 'assets/materials/flare-white.esmaterial', None, False, False, True, False)], gate)
        add(name + 'Field', [transform((0, 0, 0), None, (GATE_RADIUS - 13,) * 3), mesh('gate-field', 'assets/materials/gatefield.esmaterial', None, False, False, False, False)], gate)
        # The ring: one part, drawn six times round the way through.
        for k in range(GATE_ARCS):
            half = math.radians(k * 360 / GATE_ARCS) / 2
            add(f'{name}Arc{k}', [transform((0, 0, 0), {'x': 0, 'y': 0, 'z': math.sin(half), 'w': math.cos(half)} if k else None),
                                  mesh('gate-arc', 'assets/models/gate-arc.esmaterial', 'assets/models/gate-arc_color.png', True, True, True, False)], gate)
    # The anchorage is out of the way of a voyage alone; in a sector the game puts it where the server says the station is.
    yaw = lambda degrees: {'x': 0, 'y': math.sin(math.radians(degrees) / 2), 'z': 0, 'w': math.cos(math.radians(degrees) / 2)}
    station = add('Station', [transform((0, -120000, 0))])
    add('StationCore', [transform(), mesh('station', 'assets/models/station.esmaterial', 'assets/models/station_color.png', True, True, True, False)], station)
    # The hub and tower: a quarter, drawn four times round.
    for k in range(STATION_TOWERS):
        add(f'StationTower{k}', [transform((0, 0, 0), yaw(k * 360 / STATION_TOWERS) if k else None),
                                 mesh('station-tower', 'assets/models/station-tower.esmaterial', 'assets/models/station-tower_color.png', True, True, True, False)], station)
    for i, (turn, kind) in enumerate([(0, 'station-wing'), (90, 'station-wing'), (-90, 'station-wing'), (180, 'station-bay')]):
        add(f'StationWing{i}', [transform((0, 0, 0), yaw(turn) if turn else None), mesh(kind, f'assets/models/{kind}.esmaterial', f'assets/models/{kind}_color.png', True, True, True, False)], station)
    add('Planet', [transform(HOME['at'], None, (HOME['radius'],) * 3), mesh('planet', 'assets/materials/world-planet.esmaterial', None, False, True, True, False)])
    add('Atmosphere', [transform(HOME['at'], None, (HOME['radius'] * HOME['air'],) * 3), mesh('shell', 'assets/materials/world-air.esmaterial', None, False, False, True, False, LAYERS['far'])])
    add('Ring', [transform(HOME['at'], look((0, 0, 0), HOME['ring']['normal']), (HOME['radius'] * HOME['ring']['outer'],) * 3),
                 mesh('gate-field', 'assets/materials/world-ring.esmaterial', None, False, False, False, False, LAYERS['far'])])
    # The air she falls through on her way down to a world: the jump tunnel's sheath, drawn as burning air and then as cloud.
    add('Entry', [transform((0, 0, 0), None, (0.001,) * 3), mesh('warp', 'assets/materials/entry.esmaterial', None, False, False, False, False, LAYERS['tunnel'])], ship)
    SCENE.write_text(json.dumps({'version': 4, 'name': 'SpaceFrigate', 'entities': entities}, indent=1) + '\n')
    stamp(SCENE, 'scene')
    boot = [{'id': 0, 'name': 'BootCamera', 'parent': None, 'children': [], 'visible': True, 'components': [
        transform((0, 0, 0), look((0, 0, 0), (-0.55, 0.12, -0.8))),
        {'type': 'Camera', 'data': {'projectionType': 0, 'fov': 34, 'nearPlane': 1, 'farPlane': 30000, 'isActive': True, 'priority': 0, 'clearFlags': 3}},
        {'type': 'PostProcessVolume', 'data': {'isGlobal': True, 'weight': 1, 'priority': 0, 'effects': [effect for effect in effects if effect['type'] in ('nebula', 'colorGrade', 'filmGrain', 'vignette')]}},
    ]}]
    BOOT.write_text(json.dumps({'version': 4, 'name': 'Boot', 'entities': boot}, indent=1) + '\n')
    stamp(BOOT, 'scene')
    vec = lambda v: '{ x: %s, y: %s, z: %s }' % tuple(round(c, 5) for c in v)
    (ROOT / 'src/shieldShape.ts').write_text('export const SHIELD = {\n    at: %s,\n    scale: %s,\n    profile: %s,\n} as const;\n' % (vec(SHIELD['at']), vec(SHIELD['scale']), json.dumps(SHIELD['profile'])))


for part, make in (('grain', make_grain), ('fx', make_fx), ('models', make_models), ('materials', make_materials), ('anchorage', make_anchorage), ('scene', make_scene)):
    if part in ONLY:
        make()
        print(part, 'done')

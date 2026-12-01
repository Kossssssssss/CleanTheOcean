# Генерує всі моделі гри в Blender і експортує один GLB.
#
#   D:\Blender\blender.exe -b --factory-startup --python blender/build_models.py -- src/assets/ocean.glb [preview_dir]
#
# Осі Blender: вперед = −Y (у three.js стане +Z), вгору = +Z (у three.js +Y).
# Кожна модель — Empty на початку координат з дочірніми мешами; гра зливає їх в одну геометрію.

import bpy
import bmesh
import math
import os
import random
import sys
from mathutils import Matrix, Vector, noise

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
HERE = os.path.dirname(os.path.abspath(__file__))
# Нестиснутий GLB; у гру його кладе `npm run models:pack` (gltfpack → src/assets/ocean.glb)
OUT = os.path.abspath(argv[0]) if argv else os.path.join(HERE, "out", "ocean.glb")
PREVIEW = os.path.abspath(argv[1]) if len(argv) > 1 else None
rng = random.Random(42)
TAU = math.pi * 2

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scene = bpy.context.scene
coll = scene.collection


# ---------------------------------------------------------------- утиліти

def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def curve(points, t):
    """Плавна інтерполяція по точках (t, value)."""
    if t <= points[0][0]:
        return points[0][1]
    for (t0, v0), (t1, v1) in zip(points, points[1:]):
        if t <= t1:
            k = (t - t0) / (t1 - t0)
            k = k * k * (3 - 2 * k)
            return v0 + (v1 - v0) * k
    return points[-1][1]


def srgb_to_lin(h):
    c = [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255]
    return [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]


_mats = {}


def M(h, rough=0.6, metal=0.0, glow=0.0):
    """glow > 0 — грань світиться власним кольором (у грі — атрибут glow, див. src/assets.ts)."""
    key = (h, rough, metal, glow)
    if key in _mats:
        return _mats[key]
    m = bpy.data.materials.new(f"c{h:06x}" + ("g" if glow else ""))
    lin = srgb_to_lin(h)
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF") if nt else None
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*lin, 1.0)
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
        if glow:
            name = "Emission Color" if "Emission Color" in bsdf.inputs else "Emission"
            bsdf.inputs[name].default_value = (*lin, 1.0)
            bsdf.inputs["Emission Strength"].default_value = glow
    m.diffuse_color = (*lin, 1.0)
    _mats[key] = m
    return m


def root(name):
    e = bpy.data.objects.new(name, None)
    coll.objects.link(e)
    return e


class Part:
    """Обгортка над bmesh: трансформації, розфарбування граней, перетворення на об'єкт."""

    def __init__(self, bm):
        self.bm = bm
        self.mats = []

    # --- геометрія
    def xf(self, fn):
        for v in self.bm.verts:
            v.co = Vector(fn(v.co.copy()))
        return self

    def mat4(self, m):
        bmesh.ops.transform(self.bm, matrix=m, verts=self.bm.verts)
        return self

    def move(self, x, y, z):
        return self.mat4(Matrix.Translation((x, y, z)))

    def rot(self, axis, ang):
        return self.mat4(Matrix.Rotation(ang, 4, axis))

    def scale(self, x, y, z):
        return self.mat4(Matrix.Diagonal((x, y, z, 1)))

    def solidify(self, t):
        bmesh.ops.solidify(self.bm, geom=self.bm.faces[:], thickness=t)
        return self

    def tri(self):
        bmesh.ops.triangulate(self.bm, faces=self.bm.faces[:])
        return self

    def outward(self):
        """Нормалі назовні (для товстих видавлених багатокутників)."""
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        return self

    def center_x(self):
        xs = [v.co.x for v in self.bm.verts]
        return self.move(-(min(xs) + max(xs)) / 2, 0, 0)

    # --- кольори
    def color(self, m):
        self.bm.normal_update()
        for f in self.bm.faces:
            mm = m(f) if callable(m) else m
            if mm not in self.mats:
                self.mats.append(mm)
            f.material_index = self.mats.index(mm)
        return self

    def obj(self, name, parent, smooth_shade=False, subsurf=0, wire=0.0):
        me = bpy.data.meshes.new(name)
        self.bm.normal_update()
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        for p in me.polygons:
            p.use_smooth = smooth_shade
        o = bpy.data.objects.new(name, me)
        coll.objects.link(o)
        o.parent = parent
        if subsurf or wire:
            if wire:
                w = o.modifiers.new("w", "WIREFRAME")
                w.thickness = wire
                w.use_even_offset = True
                w.use_replace = True
            if subsurf:
                s = o.modifiers.new("s", "SUBSURF")
                s.levels = subsurf
                s.render_levels = subsurf
            dg = bpy.context.evaluated_depsgraph_get()
            new = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
            o.modifiers.clear()
            old = o.data
            o.data = new
            bpy.data.meshes.remove(old)
            for p in new.polygons:
                p.use_smooth = smooth_shade
        return o


def center(f):
    return f.calc_center_median()


# ---------------------------------------------------------------- примітиви (bmesh)

def sphere(seg=16, rings=10, r=0.5):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=r)
    return Part(bm)


def ico(sub=2, r=0.5):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
    return Part(bm)


def cyl(seg=12, r1=0.5, r2=None, depth=1.0, caps=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=r1,
                          radius2=r1 if r2 is None else r2, depth=depth)
    return Part(bm)


def box(x, y, z):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    p = Part(bm)
    return p.scale(x, y, z)


def tube(seg, r1, r2, length, rings=1, caps=True):
    """Циліндр уздовж +Z від 0 до length з кількома кільцями (для вигинання)."""
    bm = bmesh.new()
    rows = []
    for i in range(rings + 1):
        t = i / rings
        r = lerp(r1, r2, t)
        rows.append([bm.verts.new((math.cos(a) * r, math.sin(a) * r, t * length))
                     for a in (TAU * k / seg for k in range(seg))])
    for i in range(rings):
        for k in range(seg):
            a, b = rows[i][k], rows[i][(k + 1) % seg]
            c, d = rows[i + 1][(k + 1) % seg], rows[i + 1][k]
            bm.faces.new((a, b, c, d))
    if caps:
        bm.faces.new(list(reversed(rows[0])))
        bm.faces.new(rows[-1])
    return Part(bm)


def torus(R, r, seg=24, mseg=8):
    bm = bmesh.new()
    rows = []
    for i in range(seg):
        a = TAU * i / seg
        ca, sa = math.cos(a), math.sin(a)
        rows.append([bm.verts.new(((R + r * math.cos(b)) * ca, (R + r * math.cos(b)) * sa, r * math.sin(b)))
                     for b in (TAU * k / mseg for k in range(mseg))])
    for i in range(seg):
        for k in range(mseg):
            a, b = rows[i][k], rows[i][(k + 1) % mseg]
            c, d = rows[(i + 1) % seg][(k + 1) % mseg], rows[(i + 1) % seg][k]
            bm.faces.new((a, d, c, b))
    return Part(bm)


def poly(points, plane="yz", offset=0.0, thick=0.0):
    """Плаский багатокутник; plane задає, в якій площині лежать 2D-точки."""
    bm = bmesh.new()
    vs = []
    for p in points:
        if plane == "yz":
            vs.append(bm.verts.new((offset, p[0], p[1])))
        elif plane == "xy":
            vs.append(bm.verts.new((p[0], p[1], offset)))
        else:  # xz
            vs.append(bm.verts.new((p[0], offset, p[1])))
    bm.faces.new(vs)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    part = Part(bm)
    if thick:
        part.solidify(thick)
        d = -thick / 2
        part.move(d if plane == "yz" else 0, d if plane == "xz" else 0, d if plane == "xy" else 0)
    return part


def limb(p0, p1, r0, r1, seg=8):
    """Циліндр між двома точками."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    part = tube(seg, r0, r1, d.length)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    part.mat4(Matrix.Translation(p0) @ q.to_matrix().to_4x4())
    return part


def wavy_tube(seg, r1, r2, length, rings, fx, fy=None):
    p = tube(seg, r1, r2, length, rings)

    def f(c):
        t = c.z / length
        return (c.x + fx(t), c.y + (fy(t) if fy else 0), c.z)

    return p.xf(f)


def lathe(profile, seg=16):
    """Тіло обертання навколо Z; profile — [(radius, z), ...] знизу вгору."""
    bm = bmesh.new()
    rows = []
    for r, z in profile:
        if r < 1e-4:
            rows.append([bm.verts.new((0, 0, z))])
        else:
            rows.append([bm.verts.new((math.cos(a) * r, math.sin(a) * r, z)) for a in (TAU * k / seg for k in range(seg))])
    for i in range(len(rows) - 1):
        A, B = rows[i], rows[i + 1]
        for k in range(seg):
            if len(A) == 1 and len(B) == 1:
                continue
            if len(A) == 1:
                bm.faces.new((A[0], B[k], B[(k + 1) % seg])[::-1])
            elif len(B) == 1:
                bm.faces.new((A[k], A[(k + 1) % seg], B[0]))
            else:
                bm.faces.new((A[k], A[(k + 1) % seg], B[(k + 1) % seg], B[k]))
    return Part(bm)


def sweep(pts, radii, seg=6, caps=True):
    """Трубка вздовж ламаної pts (радіус radii[i] у кожній точці) без швів на згинах."""
    bm = bmesh.new()
    rows = []
    n = len(pts)
    prev = None
    for i, p in enumerate(pts):
        p = Vector(p)
        t = (Vector(pts[min(i + 1, n - 1)]) - Vector(pts[max(i - 1, 0)])).normalized()
        if prev is None:
            ref = Vector((0, 0, 1)) if abs(t.z) < 0.95 else Vector((1, 0, 0))
            side = t.cross(ref).normalized()
        else:
            side = (prev - t * prev.dot(t)).normalized()  # без перекручування
        prev = side
        nrm = t.cross(side)
        rows.append([bm.verts.new(p + (side * math.cos(a) + nrm * math.sin(a)) * radii[i])
                     for a in (TAU * k / seg for k in range(seg))])
    for i in range(n - 1):
        for k in range(seg):
            bm.faces.new((rows[i][k], rows[i][(k + 1) % seg], rows[i + 1][(k + 1) % seg], rows[i + 1][k]))
    if caps:
        bm.faces.new(list(reversed(rows[0])))
        bm.faces.new(rows[-1])
    return Part(bm)


def eye(parent, x, y, z, r, iris=0xd9c27a, name="eye"):
    sphere(10, 6, r).color(M(0xf2f2ea, 0.3)).move(x, y, z).obj(name + "_w", parent, True)
    ox = 0.55 * r * (1 if x >= 0 else -1)
    sphere(10, 6, r * 0.62).color(M(iris, 0.3)).move(x + ox * 0.75, y - r * 0.15, z).obj(name + "_i", parent, True)
    sphere(8, 5, r * 0.42).color(M(0x05080a, 0.1)).move(x + ox, y - r * 0.2, z).obj(name + "_p", parent, True)


# ---------------------------------------------------------------- тіло тварини

def body(prof_w, prof_t, prof_b, length, seg=18, rings=12, zc=None, y0=0.0):
    """Тіло обертання вздовж Y: ніс на −Y. prof_* — функції t→радіус (ширина, верх, низ)."""
    p = sphere(seg, rings, 0.5)

    def f(c):
        x, y, z = c.x, -c.z, c.y  # полюси з осі Z на вісь Y
        t = y + 0.5
        r = math.hypot(x, z)
        dx, dz = (x / r, z / r) if r > 1e-6 else (0.0, 0.0)
        R = 1.0 if r > 1e-6 else 0.0
        nx = dx * prof_w(t) * R
        nz = dz * (prof_t(t) if dz > 0 else prof_b(t)) * R + (zc(t) if zc else 0.0)
        return (nx, y * length + y0, nz)

    return p.xf(f)


def countershade(length, y0, prof_t, prof_b, top, mid, belly, split=0.3, low=-0.25, extra=None):
    """Колір грані за висотою на боці тіла: темна спина, світле черево."""

    def fn(f):
        c = center(f)
        t = (c.y - y0) / length + 0.5
        h = prof_t(t) if c.z > 0 else prof_b(t)
        zn = c.z / max(h, 1e-4)
        if extra:
            r = extra(f, c, t, zn)
            if r is not None:
                return r
        if zn > split:
            return top
        if zn < low:
            return belly
        return mid

    return fn


# ---------------------------------------------------------------- риби

def tail_points(kind, yr, tl, th, sh):
    if kind == "fork":
        return [(yr - 0.02, sh), (yr + tl * 0.7, th * 0.75), (yr + tl, th), (yr + tl * 0.55, 0.0), (yr + tl, -th),
                (yr + tl * 0.7, -th * 0.75), (yr - 0.02, -sh)]
    if kind == "crescent":
        return [(yr - 0.02, sh), (yr + tl * 0.45, th * 0.55), (yr + tl, th * 1.05), (yr + tl * 0.72, th * 0.35),
                (yr + tl * 0.6, 0.0), (yr + tl * 0.72, -th * 0.35), (yr + tl, -th * 1.05), (yr + tl * 0.45, -th * 0.55),
                (yr - 0.02, -sh)]
    if kind == "round":
        pts = [(yr - 0.02, sh)]
        for i in range(9):
            a = math.pi / 2 - math.pi * i / 8
            pts.append((yr + tl * 0.35 + tl * 0.65 * math.cos(a), th * math.sin(a)))
        pts.append((yr - 0.02, -sh))
        return pts
    if kind == "shark":  # верхня лопать довша за нижню
        return [(yr - 0.02, sh), (yr + tl * 0.55, th * 0.6), (yr + tl, th * 1.25), (yr + tl * 0.82, th * 0.85),
                (yr + tl * 0.45, 0.0), (yr + tl * 0.5, -th * 0.55), (yr - 0.02, -sh)]
    # square
    return [(yr - 0.02, sh), (yr + tl * 0.9, th), (yr + tl, th * 0.4), (yr + tl, -th * 0.4), (yr + tl * 0.9, -th),
            (yr - 0.02, -sh)]


def make_fish(name, s):
    r = root(name)
    L, W, Ht, Hb = s["L"], s["W"], s["Ht"], s["Hb"]
    taper = s.get("taper", 0.65)
    y0 = -0.08

    def k(t):
        return (1.0 - taper * smooth(0.4, 1.0, t)) * math.sqrt(max(0.0, 1 - (2 * t - 1) ** 2)) ** 0.85

    pw = lambda t: W * k(t)
    pt = lambda t: Ht * k(t) * (1 + s.get("hump", 0) * math.sin(math.pi * min(1, t * 1.3)))
    pb = lambda t: Hb * k(t)
    b = body(pw, pt, pb, L, s.get("seg", 18), s.get("rings", 12), y0=y0)
    b.color(countershade(L, y0, pt, pb, M(s["top"], 0.45), M(s["mid"], 0.35), M(s["belly"], 0.4),
                         s.get("split", 0.3), s.get("low", -0.25), s.get("pattern")))
    b.obj(name + "_body", r, True, s.get("subsurf", 0))

    fin = M(s.get("fin", s["mid"]), 0.5)
    tail = M(s.get("tailc", s.get("fin", s["mid"])), 0.5)
    yr = y0 + L * 0.5 - 0.03
    tl, th = s.get("tl", L * 0.3), s.get("th", Ht * 1.1)
    poly(tail_points(s.get("tail", "fork"), yr, tl, th, Ht * 0.12), "yz", 0, 0.012).color(tail).obj(name + "_tail", r)

    # спинний плавець
    d0, d1, dh = s.get("dorsal", (0.25, 0.6, Ht * 0.7))
    ya, yb = y0 + (d0 - 0.5) * L, y0 + (d1 - 0.5) * L
    za, zb = pt(d0) * 0.85, pt(d1) * 0.85
    poly([(ya, za), (lerp(ya, yb, 0.15), za + dh * 0.95), (lerp(ya, yb, 0.5), za + dh), (yb + (yb - ya) * 0.15, zb + dh * 0.4),
          (yb, zb)], "yz", 0, 0.01).color(M(s.get("dfin", s.get("fin", s["mid"])), 0.5)).obj(name + "_dorsal", r)
    # анальний плавець
    a0, a1, ah = s.get("anal", (0.6, 0.78, Hb * 0.5))
    ya, yb = y0 + (a0 - 0.5) * L, y0 + (a1 - 0.5) * L
    za, zb = -pb(a0) * 0.85, -pb(a1) * 0.85
    poly([(ya, za), (lerp(ya, yb, 0.4), za - ah), (yb + (yb - ya) * 0.2, zb - ah * 0.5), (yb, zb)], "yz", 0, 0.01) \
        .color(fin).obj(name + "_anal", r)
    # грудні плавці
    ps = s.get("pect", 0.16) * L
    py = y0 - L * 0.18
    for side in (-1, 1):
        poly([(0, 0), (ps * 0.9, ps * 0.45), (ps * 0.75, ps * 0.85), (0.02, ps * 0.4)], "xy", 0, 0.008) \
            .xf(lambda c, side=side: (c.x * side, c.y, c.z)) \
            .rot("Y", side * 0.6).move(side * pw(0.32) * 0.8, py, -pb(0.32) * 0.2).color(fin).obj(name + "_pect", r)
    # очі
    et = s.get("eye_t", 0.12)
    er = s.get("eye", 0.045) * L / 1.0
    ey = y0 + (et - 0.5) * L
    for side in (-1, 1):
        eye(r, side * pw(et) * 0.82, ey, pt(et) * 0.25, er, s.get("iris", 0xd9c27a), name + f"_eye{side}")
    if "extra" in s:
        s["extra"](r, L, y0, pw, pt, pb)
    return r


def spots(chance, col, seed):
    rr = random.Random(seed)
    cache = {}

    def fn(f, c, t, zn):
        key = f.index
        if key not in cache:
            cache[key] = rr.random() < chance
        return col if cache[key] and zn > -0.1 else None

    return fn


def build_fish():
    # Сардина: синьо-зелена спина, срібні боки, ряд темних плям
    def sardine_pat(f, c, t, zn):
        if 0.18 < zn < 0.32 and 0.2 < t < 0.6 and int(t * 18) % 2 == 0:
            return M(0x24323d, 0.4)
        return None

    make_fish("fish_sardine", dict(L=1.0, W=0.065, Ht=0.11, Hb=0.1, top=0x2d6a82, mid=0xc9d7df, belly=0xf1f5f7, fin=0x9fb3c0,
                                   pattern=sardine_pat, tail="fork", dorsal=(0.35, 0.5, 0.07), pect=0.12, eye=0.05, seg=14, rings=10))

    # Риба-клоун: помаранчева з білими смугами в чорній облямівці
    def clown_pat(f, c, t, zn):
        for a, b in ((0.18, 0.3), (0.47, 0.6), (0.9, 1.01)):
            if a - 0.03 < t < a or b < t < b + 0.03:
                return M(0x111111, 0.4)
            if a <= t <= b:
                return M(0xffffff, 0.35)
        return None

    make_fish("fish_clown", dict(L=0.82, W=0.13, Ht=0.25, Hb=0.21, taper=0.45, top=0xff7a1a, mid=0xff8a2a, belly=0xffa050,
                                 fin=0xff8a2a, tailc=0xff7a1a, pattern=clown_pat, tail="round", tl=0.24, th=0.2,
                                 dorsal=(0.25, 0.75, 0.14), anal=(0.6, 0.8, 0.1), pect=0.2, eye=0.06, subsurf=1, seg=16, rings=12))

    # Риба-хірург: синя, плоска, жовтий хвіст, темна «палітра»
    def tang_pat(f, c, t, zn):
        if 0.28 < t < 0.85 and 0.05 < zn < 0.6 and abs(zn - 0.32 - (t - 0.55) * 0.4) < 0.22:
            return M(0x0d1b4a, 0.4)
        return None

    make_fish("fish_tang", dict(L=0.78, W=0.07, Ht=0.36, Hb=0.33, taper=0.5, top=0x2563eb, mid=0x2f6ff0, belly=0x3b7cf5,
                                fin=0x1a3faa, tailc=0xffd21a, dfin=0x1a3faa, pattern=tang_pat, tail="square", tl=0.22, th=0.24,
                                dorsal=(0.15, 0.88, 0.1), anal=(0.45, 0.88, 0.09), pect=0.2, eye=0.06, iris=0x111111,
                                subsurf=1, seg=16, rings=12))

    # Риба-папуга: зелена луска, рожеві плавці, «дзьоб»
    rr = random.Random(5)
    scale_cache = {}

    def parrot_pat(f, c, t, zn):
        if t < 0.06:
            return M(0xe8f0e0, 0.3)
        if 0.06 <= t < 0.2 and -0.2 < zn < 0.3:
            return M(0xf472b6, 0.4)
        if f.index not in scale_cache:
            scale_cache[f.index] = rr.random()
        v = scale_cache[f.index]
        return M(0x2bb585, 0.4) if v < 0.33 else M(0x46e0a6, 0.4) if v < 0.66 else None

    make_fish("fish_parrot", dict(L=0.95, W=0.14, Ht=0.26, Hb=0.23, taper=0.55, top=0x2fbf8a, mid=0x34d399, belly=0x7fe8c0,
                                  fin=0xf472b6, tailc=0xf472b6, pattern=parrot_pat, tail="crescent", tl=0.26, th=0.26,
                                  dorsal=(0.2, 0.82, 0.08), pect=0.2, eye=0.045, iris=0xffcf40, subsurf=1, seg=16, rings=12))

    # Тунець: темна спина, срібне черево, жовті плавнички
    def tuna_extra(r, L, y0, pw, pt, pb):
        for i in range(6):
            t = 0.66 + i * 0.045
            y = y0 + (t - 0.5) * L
            for sgn in (1, -1):
                z = (pt(t) if sgn > 0 else -pb(t)) * 0.9
                poly([(y - 0.015, z), (y + 0.02, z + sgn * 0.045), (y + 0.03, z)], "yz", 0, 0.008) \
                    .color(M(0xf2c94c, 0.4)).obj(f"fish_tuna_let{i}{sgn}", r)

    make_fish("fish_tuna", dict(L=1.05, W=0.12, Ht=0.17, Hb=0.16, taper=0.82, top=0x1d2f5e, mid=0xb7c6d4, belly=0xe6edf2,
                                fin=0x52607a, tailc=0x1d2f5e, dfin=0xf2c94c, tail="crescent", tl=0.26, th=0.32, split=0.15,
                                dorsal=(0.3, 0.45, 0.14), anal=(0.55, 0.65, 0.1), pect=0.22, eye=0.04, extra=tuna_extra,
                                subsurf=1, seg=16, rings=12))

    # Риба-ліхтарик: темна, великі очі, світні цятки
    def lantern_extra(r, L, y0, pw, pt, pb):
        for i in range(8):
            t = 0.2 + i * 0.08
            y = y0 + (t - 0.5) * L
            for side in (-1, 1):
                sphere(6, 4, 0.018).color(M(0x7ff9ff, 0.2)).move(side * pw(t) * 0.7, y, -pb(t) * 0.55) \
                    .obj(f"fish_lantern_dot{i}{side}", r)

    make_fish("fish_lantern", dict(L=0.9, W=0.08, Ht=0.15, Hb=0.14, top=0x23304a, mid=0x4c5a74, belly=0x8896ac, fin=0x3a4a6a,
                                   tail="fork", dorsal=(0.35, 0.5, 0.08), pect=0.14, eye=0.085, iris=0x7ff9ff,
                                   extra=lantern_extra, seg=14, rings=10))

    # Губан-чистильник: синя спина, чорна смуга вздовж тіла, біле черево
    def cleaner_pat(f, c, t, zn):
        if t > 0.06 and abs(zn - 0.05) < 0.16 + 0.22 * t:
            return M(0x0d1620, 0.4)
        return None

    make_fish("fish_cleaner", dict(L=0.95, W=0.07, Ht=0.12, Hb=0.11, taper=0.55, top=0x3aa0ff, mid=0x7cc4ff, belly=0xeaf4ff,
                                   fin=0x3aa0ff, tailc=0x0d1620, pattern=cleaner_pat, tail="round", tl=0.2, th=0.12,
                                   dorsal=(0.2, 0.85, 0.05), anal=(0.55, 0.85, 0.04), pect=0.15, eye=0.05, iris=0x1a1a1a,
                                   seg=16, rings=12))


# ---------------------------------------------------------------- великі тварини

def build_dolphin():
    r = root("dolphin")
    L = 2.5
    pw = lambda t: curve([(0, 0.0), (0.04, 0.05), (0.1, 0.08), (0.2, 0.22), (0.42, 0.3), (0.65, 0.22), (0.85, 0.08), (1.0, 0.03)], t)
    pt = lambda t: curve([(0, 0.0), (0.04, 0.05), (0.1, 0.09), (0.16, 0.25), (0.42, 0.32), (0.65, 0.25), (0.85, 0.12), (1.0, 0.03)], t)
    pb = lambda t: curve([(0, 0.0), (0.04, 0.04), (0.1, 0.07), (0.2, 0.22), (0.42, 0.3), (0.65, 0.2), (0.85, 0.1), (1.0, 0.03)], t)
    zc = lambda t: -0.04 * (1 - smooth(0.0, 0.2, t))
    b = body(pw, pt, pb, L, 22, 16, zc)
    b.color(countershade(L, 0, pt, pb, M(0x4e6274, 0.35), M(0x8a9cad, 0.3), M(0xe4ebf0, 0.35), 0.35, -0.2))
    b.obj("dolphin_body", r, True, 1)
    grey = M(0x55697b, 0.35)
    poly([(-0.12, 0.27), (0.05, 0.4), (0.25, 0.58), (0.2, 0.47), (0.25, 0.3)], "yz", 0, 0.03).color(grey).obj("dolphin_dorsal", r)
    fl = [(0.0, 1.08), (0.18, 1.16), (0.42, 1.3), (0.47, 1.36), (0.32, 1.35), (0.12, 1.32), (0.0, 1.38)]
    fl = fl + [(-x, y) for x, y in reversed(fl[1:-1])]
    poly(fl, "xy", 0, 0.03).color(grey).obj("dolphin_flukes", r)
    for side in (-1, 1):
        poly([(0, 0), (0.28, 0.1), (0.36, 0.2), (0.12, 0.14)], "xy", 0, 0.025).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .rot("Y", side * 0.55).move(side * 0.2, -0.45, -0.16).color(grey).obj("dolphin_pect", r)
        eye(r, side * 0.16, -0.85, 0.02, 0.025, 0x3b2a1a, f"dolphin_eye{side}")
    cyl(8, 0.025, depth=0.01).color(M(0x1a1f24)).move(0, -0.62, 0.3).obj("dolphin_blow", r)


def build_whale():
    r = root("whale")
    L = 9.6
    pw = lambda t: curve([(0, 0.0), (0.02, 0.45), (0.12, 0.85), (0.35, 1.35), (0.6, 1.1), (0.82, 0.38), (1.0, 0.12)], t)
    pt = lambda t: curve([(0, 0.0), (0.02, 0.2), (0.12, 0.55), (0.35, 1.25), (0.6, 1.1), (0.82, 0.45), (1.0, 0.12)], t)
    pb = lambda t: curve([(0, 0.0), (0.02, 0.3), (0.15, 0.95), (0.35, 1.3), (0.6, 0.95), (0.82, 0.35), (1.0, 0.1)], t)

    def grooves(f, c, t, zn):
        if zn < -0.35 and t < 0.55:
            return M(0xd5dee5, 0.5) if int((c.x + 5) / 0.16) % 2 == 0 else M(0x93a3af, 0.5)
        return None

    b = body(pw, pt, pb, L, 26, 18)
    b.color(countershade(L, 0, pt, pb, M(0x22313f, 0.5), M(0x3b4f63, 0.5), M(0xcfd9e0, 0.5), 0.1, -0.35, grooves))
    b.obj("whale_body", r, True, 1)
    knob = M(0x2c3d4d, 0.6)
    rr = random.Random(9)
    for i in range(14):
        t = 0.02 + rr.random() * 0.13
        y = (t - 0.5) * L
        x = (rr.random() - 0.5) * pw(t) * 1.0
        z = pt(t) * math.sqrt(max(0, 1 - (x / max(pw(t), 0.01)) ** 2)) * 0.97
        sphere(6, 4, 0.08 + rr.random() * 0.05).color(knob).move(x, y, z).obj(f"whale_knob{i}", r)
    dark, light = M(0x22313f, 0.5), M(0xdfe6ea, 0.5)
    fl = [(0.0, 4.4), (0.6, 4.55), (1.4, 4.8), (1.9, 5.1), (1.7, 5.25), (1.2, 5.15), (0.8, 5.22), (0.4, 5.12), (0.0, 5.2)]
    fl = fl + [(-x, y) for x, y in reversed(fl[1:-1])]
    poly(fl, "xy", 0, 0.12).color(lambda f: light if f.normal.z < -0.5 else dark).obj("whale_flukes", r)
    poly([(1.5, 0.95), (1.85, 1.35), (2.1, 1.0), (2.05, 0.95)], "yz", 0, 0.12).color(dark).obj("whale_dorsal", r)
    for side in (-1, 1):
        pts = [(0, 0.1)]
        for i in range(1, 9):
            u = i / 8
            pts.append((u * 3.2, 0.1 - 0.25 * u + (0.07 if i % 2 else 0.0)))
        pts += [(3.3, -0.3), (2.6, -0.55), (1.6, -0.7), (0.7, -0.68), (0.05, -0.5)]
        poly(pts, "xy", 0, 0.1).xf(lambda c, s=side: (c.x * s, c.y, c.z)).rot("Z", side * 0.35).rot("Y", side * 0.45) \
            .move(side * 1.05, -1.4, -0.65).color(light).obj("whale_pect", r)
        eye(r, side * 1.05, -2.35, -0.25, 0.09, 0x3b2a1a, f"whale_eye{side}")


def build_turtle():
    r = root("turtle")
    rr = random.Random(3)
    shells = [M(0x6b5530, 0.55), M(0x7d6538, 0.55), M(0x5a4626, 0.55), M(0x8a7040, 0.55)]

    def shell_shape(c):
        x, y, z = c.x, c.y, c.z
        z = z * 0.55 if z > 0 else z * 0.14
        return (x * 1.0, y * 1.25, z)

    cache = {}

    def shell_col(f):
        c = center(f)
        if f.normal.z < -0.4:
            return M(0xd9c99a, 0.6)
        if abs(c.z) < 0.035:
            return M(0x9a7d48, 0.55)
        key = (round(math.atan2(c.y, c.x) * 2.2), round(c.z * 14))
        if key not in cache:
            cache[key] = shells[rr.randrange(len(shells))]
        return cache[key]

    sphere(20, 10, 0.5).xf(shell_shape).color(shell_col).obj("turtle_shell", r, False)
    skin = [M(0x8a9a6a, 0.6), M(0x6b7a4c, 0.6), M(0xa5b07e, 0.6)]
    sk = lambda f: skin[hash((round(center(f).x * 40), round(center(f).y * 40))) % 3]
    sphere(12, 8, 0.5).scale(0.17, 0.26, 0.14).move(0, -0.8, 0.03).color(sk).obj("turtle_head", r, True)
    limb((0, -0.55, 0.0), (0, -0.7, 0.02), 0.1, 0.09).color(sk).obj("turtle_neck", r, True)
    for side in (-1, 1):
        eye(r, side * 0.11, -0.9, 0.07, 0.03, 0x3a2a10, f"turtle_eye{side}")

        def front(c, s=side):
            u = max(0.0, c.x) / 0.6
            return (s * c.x, c.y * (1 - 0.65 * u) + 0.3 * u * u, c.z * (1 - 0.5 * u))

        box(0.6, 0.2, 0.05).move(0.3, 0, 0).xf(front).move(side * 0.36, -0.32, -0.02).color(sk).obj("turtle_ffl", r, True)

        def rear(c, s=side):
            u = max(0.0, c.x) / 0.26
            return (s * c.x, c.y * (1 - 0.5 * u) + 0.12 * u, c.z)

        box(0.26, 0.15, 0.04).move(0.13, 0, 0).xf(rear).rot("Z", -side * 0.5).move(side * 0.28, 0.5, -0.03) \
            .color(sk).obj("turtle_rfl", r, True)
    cyl(6, 0.05, 0.0, 0.18).rot("X", math.pi / 2).move(0, 0.68, -0.02).color(sk).obj("turtle_tail", r)


def build_ray():
    r = root("ray")
    p = sphere(24, 12, 0.5)
    rr = random.Random(4)

    def f(c):
        x, y, z = c.x, -c.z, c.y
        t = y + 0.5
        rad = math.hypot(x, z)
        dx, dz = (x / rad, z / rad) if rad > 1e-6 else (0.0, 0.0)
        R = 1.0 if rad > 1e-6 else 0.0
        wt = (0.08 + 1.12 * (t / 0.38) ** 0.8) if t < 0.38 else (1.2 * max(0.0, 1 - (t - 0.38) / 0.62) ** 1.1 + 0.03)
        th = 0.13 * math.sin(math.pi * t) ** 0.6 + 0.01
        nx = dx * wt * R
        nz = dz * th * (1 - 0.88 * abs(dx) ** 1.5) * R - 0.09 * (nx / 1.2) ** 2
        return (nx, y * 1.4, nz)

    cache = {}

    def col(fc):
        if fc.normal.z < -0.2:
            return M(0xf0f3f5, 0.5)
        if fc.index not in cache:
            cache[fc.index] = rr.random() < 0.12
        return M(0xa9b8c4, 0.5) if cache[fc.index] else M(0x4a5866, 0.5)

    p.xf(f).color(col).obj("ray_body", r, True)
    tube(6, 0.035, 0.004, 1.6, 4).rot("X", -math.pi / 2).move(0, 0.62, 0).color(M(0x3a4652)).obj("ray_tail", r, True)
    for side in (-1, 1):
        sphere(8, 5, 0.035).color(M(0x10151a, 0.2)).move(side * 0.12, -0.44, 0.08).obj("ray_eye", r, True)


def build_sunfish():
    r = root("sunfish")
    pw = lambda t: 0.17 * math.sqrt(max(0, 1 - (2 * t - 1) ** 2)) ** 0.6
    ph = lambda t: 0.72 * math.sqrt(max(0, 1 - (2 * t - 1) ** 2)) ** 0.7
    b = body(pw, ph, ph, 1.1, 18, 12)
    b.xf(lambda c: (c.x, min(c.y, 0.32), c.z))
    rr = random.Random(6)
    b.color(lambda f: M(0xd8d3c8, 0.5) if rr.random() < 0.25 else M(0xb8b3a6, 0.5)).obj("sunfish_body", r, True, 1)
    fin = M(0x8c8577, 0.5)
    poly([(0.0, 0.6), (0.18, 1.45), (0.3, 1.38), (0.3, 0.55)], "yz", 0, 0.04).color(fin).obj("sunfish_dorsal", r)
    poly([(0.0, -0.6), (0.18, -1.45), (0.3, -1.38), (0.3, -0.55)], "yz", 0, 0.04).color(fin).obj("sunfish_anal", r)
    pts = [(0.3, 0.62)]
    for i in range(9):
        z = 0.62 - i * 0.155
        pts.append((0.45 + (0.04 if i % 2 else 0.0), z))
    pts.append((0.3, -0.62))
    poly(pts, "yz", 0, 0.035).color(fin).obj("sunfish_clavus", r)
    for side in (-1, 1):
        eye(r, side * 0.11, -0.36, 0.12, 0.055, 0xc9c9c0, f"sunfish_eye{side}")
        poly([(0, 0), (0.1, 0.06), (0.12, 0.16), (0.02, 0.1)], "xy", 0, 0.015).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .move(side * 0.14, -0.2, 0.0).color(fin).obj("sunfish_pect", r)
    cyl(8, 0.04, depth=0.05).rot("X", math.pi / 2).move(0, -0.55, 0.0).color(M(0x5d574c)).obj("sunfish_mouth", r)


def build_crab():
    r = root("crab")
    shell, dark, under, tip = M(0xd8452e, 0.45), M(0xa8301e, 0.5), M(0xf0b090, 0.6), M(0x2b1a12, 0.3)
    rr = random.Random(8)

    def carapace(c):
        x, y, z = c.x, c.y, c.z
        a = math.atan2(y, x)
        k = 1 + (0.06 * math.sin(a * 9) if abs(z) < 0.15 and y < 0 else 0)
        return (x * 0.84 * k, y * 0.62 * k, z * 0.3 + 0.2)

    sphere(18, 9, 0.5).xf(carapace).color(lambda f: under if f.normal.z < -0.3 else (dark if rr.random() < 0.15 else shell)) \
        .obj("crab_shell", r, True)
    leg = M(0xe05a3a, 0.5)
    for side in (-1, 1):
        for i in range(4):
            y = -0.1 + i * 0.1
            hip = (side * 0.34, y, 0.17)
            knee = (side * 0.62, y + 0.06 * (i - 1.5), 0.33)
            foot = (side * 0.82, y + 0.1 * (i - 1.5), 0.0)
            limb(hip, knee, 0.03, 0.026, 6).color(leg).obj("crab_leg", r, True)
            limb(knee, foot, 0.026, 0.008, 6).color(lambda f, k=knee: tip if center(f).z < 0.05 else leg).obj("crab_foot", r, True)
        limb((side * 0.2, -0.24, 0.17), (side * 0.36, -0.46, 0.2), 0.04, 0.045, 6).color(leg).obj("crab_arm", r, True)
        sphere(10, 6, 0.5).scale(0.2, 0.3, 0.15).move(side * 0.4, -0.58, 0.21).color(shell).obj("crab_palm", r, True)
        cyl(6, 0.04, 0.0, 0.2).rot("X", math.pi / 2).rot("Z", math.pi).move(side * 0.36, -0.8, 0.24).color(tip).obj("crab_f1", r)
        cyl(6, 0.035, 0.0, 0.18).rot("X", math.pi / 2).rot("Z", math.pi).move(side * 0.45, -0.78, 0.17).color(tip).obj("crab_f2", r)
        limb((side * 0.08, -0.26, 0.26), (side * 0.11, -0.3, 0.38), 0.012, 0.012, 5).color(leg).obj("crab_stalk", r)
        sphere(8, 5, 0.03).color(M(0x0a0a0a, 0.2)).move(side * 0.11, -0.3, 0.4).obj("crab_eye", r, True)


def build_jelly():
    r = root("jelly")

    def bell(c):
        x, y, z = c.x, c.y, c.z
        rad = math.hypot(x, y)
        a = math.atan2(y, x)
        if z < 0:
            z = 0.1 * (1 - (rad / 0.5) ** 2)
        k = 1 + 0.06 * math.sin(a * 8) * (1 - smooth(0.0, 0.12, z))
        return (x * k, y * k, z * 0.8)

    sphere(24, 12, 0.5).xf(bell).color(M(0xffb3e0, 0.3)).obj("jelly_bell", r, True)
    for i in range(4):
        a = TAU * i / 4
        torus(0.07, 0.022, 10, 5).move(math.cos(a) * 0.15, math.sin(a) * 0.15, 0.17).color(M(0xff6fbf, 0.3)).obj("jelly_gonad", r, True)
        wavy_tube(6, 0.055, 0.012, 0.95, 12, lambda t, a=a: 0.06 * math.sin(t * 9 + a), lambda t, a=a: 0.06 * math.cos(t * 7 + a)) \
            .rot("X", math.pi).move(math.cos(a) * 0.06, math.sin(a) * 0.06, 0.05).color(M(0xff8fd0, 0.3)).obj("jelly_arm", r, True)
    for i in range(14):
        a = TAU * i / 14
        wavy_tube(4, 0.01, 0.004, 1.25, 10, lambda t, a=a: 0.05 * math.sin(t * 7 + a * 3)) \
            .rot("X", math.pi).move(math.cos(a) * 0.44, math.sin(a) * 0.44, 0.02).color(M(0xffd0ea, 0.3)).obj("jelly_tent", r, True)


# ---------------------------------------------------------------- водолаз

def build_diver():
    r = root("diver_body")
    suit, black, tank, metal, glass = M(0xf28a3a, 0.6), M(0x1e262c, 0.7), M(0xf2d24a, 0.35), M(0xb9c2c8, 0.3, 0.8), M(0x9fe8ff, 0.1)
    vest = M(0x22303a, 0.6)

    def suit_col(f):
        c = center(f)
        return black if abs(c.x) > 0.13 and c.z < 0.05 else suit

    sphere(18, 12, 0.5).scale(0.4, 0.86, 0.3).move(0, -0.05, 0).color(suit_col).obj("diver_torso", r, True)
    sphere(14, 10, 0.5).scale(0.36, 0.3, 0.27).move(0, 0.34, -0.02).color(black).obj("diver_hips", r, True)

    # Руки й ноги — окремі моделі з початком координат у суглобі, гра їх анімує (src/diver.ts).
    # Плече (±0.19, −0.36, 0) → лікоть (±0.29, −0.6, −0.12) → зап'ястя (±0.22, −0.82, −0.2);
    # стегно (±0.1, 0.38, −0.02) → коліно (±0.12, 0.75, −0.06) → щиколотка (±0.12, 1.04, −0.02), там кріпиться ласта.
    def legcol(f):
        return suit if f.normal.z > 0.6 else black

    for s, side in ((-1, "l"), (1, "r")):
        sh, el, wr = Vector((s * 0.19, -0.36, 0.0)), Vector((s * 0.29, -0.6, -0.12)), Vector((s * 0.22, -0.82, -0.2))
        u = root(f"diver_uarm_{side}")
        sphere(10, 8, 0.068).color(suit).obj("diver_shoulder", u, True)
        limb((0, 0, 0), tuple(el - sh), 0.06, 0.05).color(suit).obj("diver_uarm", u, True)
        fa = root(f"diver_farm_{side}")
        sphere(8, 6, 0.052).color(black).obj("diver_elbow", fa, True)
        limb((0, 0, 0), tuple(wr - el), 0.05, 0.04).color(black).obj("diver_farm", fa, True)
        sphere(8, 6, 0.048).scale(1, 1.4, 0.8).move(*(Vector((s * 0.21, -0.87, -0.22)) - el)).color(black).obj("diver_hand", fa, True)
        if s < 0:
            box(0.04, 0.06, 0.03).move(*(Vector((-0.24, -0.78, -0.17)) - el)).color(M(0x2a2a2a, 0.3)).obj("diver_comp", fa)
        hip, knee, ankle = Vector((s * 0.1, 0.38, -0.02)), Vector((s * 0.12, 0.75, -0.06)), Vector((s * 0.12, 1.04, -0.02))
        lg = root(f"diver_leg_{side}")
        sphere(10, 8, 0.078).color(black).obj("diver_hipj", lg, True)
        limb((0, 0, 0), tuple(knee - hip), 0.08, 0.065).color(legcol).obj("diver_thigh", lg, True)
        sphere(8, 6, 0.065).move(*(knee - hip)).color(black).obj("diver_knee", lg, True)
        limb(tuple(knee - hip), tuple(ankle - hip), 0.062, 0.045).color(legcol).obj("diver_calf", lg, True)

    sphere(14, 10, 0.13).scale(1, 1.1, 1).move(0, -0.6, 0.06).color(black).obj("diver_head", r, True)
    box(0.22, 0.06, 0.11).move(0, -0.73, 0.04).color(black).obj("diver_maskf", r)
    box(0.18, 0.02, 0.08).move(0, -0.765, 0.04).color(glass).obj("diver_glass", r)
    limb((0, -0.72, -0.06), (0, -0.78, -0.07), 0.03, 0.03).color(black).obj("diver_reg", r)
    # балон на спині
    tube(14, 0.1, 0.1, 0.56, 1).rot("X", math.pi / 2).move(0, 0.27, 0.22).color(tank).obj("diver_tank", r, True)
    sphere(14, 8, 0.1).scale(1, 0.6, 1).move(0, -0.29, 0.22).color(tank).obj("diver_tank_top", r, True)
    sphere(14, 8, 0.1).scale(1, 0.6, 1).move(0, 0.27, 0.22).color(tank).obj("diver_tank_bot", r, True)
    limb((0, -0.34, 0.22), (0, -0.42, 0.24), 0.03, 0.03).color(metal).obj("diver_valve", r)
    sphere(8, 6, 0.04).move(0.04, -0.42, 0.25).color(metal).obj("diver_stage", r, True)
    for y in (-0.15, 0.12):
        torus(0.105, 0.012, 16, 4).rot("X", math.pi / 2).move(0, y, 0.22).color(black).obj("diver_strap", r)
    hose = [(0.04, -0.42, 0.25), (0.12, -0.5, 0.2), (0.12, -0.62, 0.05), (0.04, -0.74, -0.06)]
    for a, b in zip(hose, hose[1:]):
        limb(a, b, 0.012, 0.012, 5).color(black).obj("diver_hose", r)
    sphere(14, 8, 0.5).scale(0.44, 0.7, 0.2).move(0, -0.08, 0.12).color(vest).obj("diver_vest", r, True)
    torus(0.19, 0.025, 16, 5).scale(1.05, 0.8, 1).rot("X", math.pi / 2).move(0, 0.24, -0.01).color(black).obj("diver_belt", r)
    for s in (-1, 1):
        box(0.06, 0.05, 0.05).move(s * 0.17, 0.24, 0.02).color(M(0x6c7478, 0.4, 0.5)).obj("diver_weight", r)

    f = root("diver_fin")
    yel, rail = M(0xf2d24a, 0.4), M(0x1e262c, 0.5)
    box(0.11, 0.2, 0.08).move(0, 0.06, -0.01).color(black).obj("fin_pocket", f)
    blade = [(-0.05, 0.12), (0.05, 0.12), (0.12, 0.6), (0.03, 0.56), (0.0, 0.6), (-0.03, 0.56), (-0.12, 0.6)]
    poly(blade, "xy", -0.02, 0.012).color(yel).obj("fin_blade", f)
    for s in (-1, 1):
        limb((s * 0.05, 0.12, -0.02), (s * 0.12, 0.6, -0.02), 0.012, 0.008, 5).color(rail).obj("fin_rail", f)


# ---------------------------------------------------------------- сумка для сміття
# Три моделі під рівні «Мішка» (0–2, 3–5, 6–8). Початок координат — карабін на поясі, сумка звисає вниз (−Z).
# Низ, горловина й найбільший радіус дублюються в src/diver.ts (BAGS).
# bag_fill — купка сміття всередині (основа в z=0, висота 1, діаметр ~1); гра масштабує її за заповненням.

def build_bags():
    steel, dark, yel = M(0xb9c2c8, 0.3, 0.8), M(0x1e262c, 0.6), M(0xf2d24a, 0.5)

    def bag(name, prof, seg, net_col, wire, rim_col, rim_r):
        r = root(name)
        top_r, top_z = prof[-1]
        lathe(prof, seg).color(net_col).obj(name + "_net", r, False, 0, wire)
        torus(top_r, rim_r, seg * 2, 6).move(0, 0, top_z).color(rim_col).obj(name + "_rim", r, True)
        torus(0.026, 0.006, 12, 4).rot("X", math.pi / 2).scale(1, 1, 1.5).move(0, 0, -0.035).color(steel).obj(name + "_clip", r)
        for s in (-1, 1):
            limb((0, 0, -0.07), (s * top_r * 0.92, 0, top_z), 0.007, 0.007, 5).color(dark).obj(name + "_strap", r)
        return r

    def shell(prof, seg, k=1.025):
        return lathe([(rr * k, z) for rr, z in prof], seg).solidify(0.008)

    def handles(r, name, top_r, top_z, col):
        for s in (-1, 1):
            torus(0.055, 0.008, 14, 4).rot("Y", math.pi / 2).move(0, s * top_r, top_z + 0.01).color(col).obj(name + "_handle", r)

    # 1: маленька зелена сітка
    bag("bag_1", [(0.0, -0.40), (0.07, -0.39), (0.12, -0.34), (0.14, -0.26), (0.135, -0.18), (0.11, -0.11), (0.08, -0.07)],
        12, M(0x3fae6a, 0.6), 0.007, dark, 0.009)

    # 2: більша помаранчева сітка з тканинним дном і манжетою
    p2 = [(0.0, -0.55), (0.1, -0.54), (0.17, -0.48), (0.2, -0.38), (0.2, -0.26), (0.18, -0.16), (0.15, -0.1)]
    r = bag("bag_2", p2, 14, M(0xff8a2a, 0.6), 0.008, dark, 0.013)
    shell(p2[:4], 14).color(dark).obj("bag_2_bottom", r, True)
    shell(p2[-2:], 14).color(dark).obj("bag_2_collar", r, True)
    handles(r, "bag_2", 0.15, -0.1, dark)

    # 3: велика синя сітка з жовтим каркасом, стрічками і світловідбивною смугою
    p3 = [(0.0, -0.68), (0.12, -0.67), (0.22, -0.6), (0.26, -0.48), (0.26, -0.32), (0.24, -0.2), (0.2, -0.12)]
    r = bag("bag_3", p3, 16, M(0x2f86d8, 0.6), 0.009, steel, 0.018)
    shell(p3[:4], 16).color(yel).obj("bag_3_bottom", r, True)
    shell(p3[-2:], 16).color(yel).obj("bag_3_collar", r, True)
    shell([(0.26, -0.36), (0.26, -0.31)], 16).color(M(0xeef4f6, 0.2)).obj("bag_3_stripe", r, True)
    for i in range(4):
        a = TAU * i / 4 + TAU / 8
        pts = [(math.cos(a) * (rr + 0.008), math.sin(a) * (rr + 0.008), z) for rr, z in p3[1:]]
        for p, q in zip(pts, pts[1:]):
            limb(p, q, 0.012, 0.012, 6).color(yel).obj("bag_3_band", r, True)
    handles(r, "bag_3", 0.2, -0.12, steel)

    # вміст: купка сміття
    r = root("bag_fill")
    rr = random.Random(71)
    cols = [M(0x4fa3d9, 0.3), M(0xd84a3a, 0.4), M(0xe8e8e0, 0.5), M(0x4f9a5a, 0.4), M(0xf2c94c, 0.4), M(0x2a2a2a, 0.7), M(0x8fd0e8, 0.2)]
    sphere(12, 8, 0.5).scale(0.82, 0.82, 0.92).move(0, 0, 0.47).color(M(0x5d6650, 0.8)).obj("fill_core", r, True)
    for i in range(26):
        z = rr.uniform(0.1, 0.88)
        rad = math.sqrt(max(0.0, 1 - ((z - 0.47) / 0.47) ** 2)) * 0.4
        a = rr.uniform(0, TAU)
        kind = i % 3
        p = cyl(8, 0.07, depth=0.26) if kind == 0 else box(0.2, 0.14, 0.05) if kind == 1 else ico(1, 0.09)
        p.rot("X", rr.uniform(0, TAU)).rot("Z", rr.uniform(0, TAU)).move(math.cos(a) * rad, math.sin(a) * rad, z) \
            .color(cols[i % len(cols)]).obj(f"fill_bit{i}", r, kind == 0)


# ---------------------------------------------------------------- човен

def build_boat():
    r = root("boat")
    stations = [(-3.6, 0.02, 1.3, 0.12), (-3.2, 0.48, 1.18, 0.5), (-2.6, 0.95, 1.06, 0.72), (-1.6, 1.25, 0.96, 0.82),
                (-0.4, 1.35, 0.9, 0.82), (1.0, 1.35, 0.88, 0.74), (2.4, 1.28, 0.88, 0.56), (3.3, 1.18, 0.9, 0.36)]

    def at(y):
        ys = [s[0] for s in stations]
        y = min(max(y, ys[0]), ys[-1])
        for a, b in zip(stations, stations[1:]):
            if y <= b[0]:
                k = (y - a[0]) / (b[0] - a[0])
                return tuple(lerp(a[i], b[i], k) for i in range(1, 4))
        return stations[-1][1:]

    def ring(y):
        w, hd, d = at(y)
        zs = [-d, -0.94 * d, -0.78 * d, -0.55 * d, -0.3 * d, -0.06, 0.06, 0.32, 0.45, hd - 0.12, hd]
        pts = []
        for z in zs:
            if z < 0:
                x = w * max(0.0, 1 - (abs(z) / d) ** 2.2) ** 0.5
            else:
                x = w * (1 + 0.04 * z / max(hd, 0.1))
            pts.append((x, z))
        return [(-x, z) for x, z in reversed(pts)] + pts[1:]

    n = 26
    ys = [lerp(stations[0][0], stations[-1][0], i / (n - 1)) for i in range(n)]
    bm = bmesh.new()
    rows = []
    for y in ys:
        rows.append([bm.verts.new((x, y, z)) for x, z in ring(y)])
    m = len(rows[0])
    for i in range(n - 1):
        for k in range(m - 1):
            bm.faces.new((rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]))
    bm.faces.new(rows[-1])  # транец
    bm.faces.new([rows[i][0] for i in range(n)] + [rows[i][-1] for i in reversed(range(n))])  # палуба
    hull = Part(bm)
    hull.tri()

    def hull_col(f):
        c = center(f)
        if abs(f.normal.z) > 0.95 and c.z > 0.7:
            return M(0xb08a5a, 0.7)  # дерев'яна палуба
        if c.z < -0.06:
            return M(0xb3352b, 0.6)
        if c.z < 0.06:
            return M(0x1a1a1a, 0.5)
        if 0.32 < c.z < 0.45:
            return M(0x1f4e8c, 0.4)
        return M(0xf2f0ea, 0.35)

    hull.color(hull_col).obj("boat_hull", r, True)
    # кіль, гвинт, кермо
    kb = bmesh.new()
    krow = []
    for y in [lerp(-3.0, 2.9, i / 12) for i in range(13)]:
        d = at(y)[2]
        krow.append([kb.verts.new((x, y, z)) for x, z in ((0.04, -d + 0.05), (0.04, -d - 0.16), (-0.04, -d - 0.16), (-0.04, -d + 0.05))])
    for i in range(len(krow) - 1):
        for k in range(4):
            kb.faces.new((krow[i][k], krow[i][(k + 1) % 4], krow[i + 1][(k + 1) % 4], krow[i + 1][k]))
    kb.faces.new(krow[0][::-1])
    kb.faces.new(krow[-1])
    Part(kb).color(M(0x8a2a22, 0.6)).obj("boat_keel", r)
    bronze = M(0xc9a04a, 0.3, 0.9)
    limb((0, 2.6, -0.62), (0, 3.08, -0.5), 0.03, 0.03).color(M(0x9aa0a6, 0.3, 0.9)).obj("boat_shaft", r)
    cyl(10, 0.07, 0.04, 0.14).rot("X", math.pi / 2).move(0, 3.1, -0.5).color(bronze).obj("boat_hub", r, True)
    for i in range(3):
        box(0.24, 0.02, 0.1).move(0.13, 0, 0).rot("X", 0.5).rot("Y", TAU * i / 3).move(0, 3.1, -0.5).color(bronze).obj("boat_blade", r)
    box(0.03, 0.28, 0.5).move(0, 3.38, -0.42).color(M(0x8a2a22, 0.6)).obj("boat_rudder", r)
    # рубка
    white, glass, trim = M(0xf4f2ec, 0.35), M(0x1f3a4f, 0.1), M(0x2b3a44, 0.5)

    def cabin(c):
        k = 1 - 0.06 * max(0.0, c.z)
        return (c.x * k, c.y - (0.12 * max(0.0, c.z) if c.y < 0 else 0), c.z)

    box(1.9, 2.0, 1.1).move(0, 0, 0.55).xf(cabin).move(0, -0.4, 0.86).color(white).obj("boat_cabin", r)
    box(2.1, 2.3, 0.08).move(0, -0.4, 2.0).color(white).obj("boat_roof", r)
    for i in range(3):
        x = (i - 1) * 0.55
        box(0.45, 0.04, 0.42).rot("X", -0.12).move(x, -1.37, 1.55).color(glass).obj("boat_wf", r)
    for s in (-1, 1):
        for y in (-0.9, -0.1):
            box(0.04, 0.55, 0.38).move(s * 0.9, y, 1.5).color(glass).obj("boat_ws", r)
        torus(0.22, 0.05, 16, 6).rot("Y", math.pi / 2).move(s * 0.93, 0.35, 1.35) \
            .color(lambda f: M(0xff6a2a, 0.5) if int((math.atan2(center(f).z - 1.35, center(f).y - 0.35) + 4) / 0.785) % 2 else white) \
            .obj("boat_lifering", r)
    box(0.6, 0.05, 0.9).move(0, 0.62, 1.3).color(trim).obj("boat_door", r)
    # щогла з радаром і вогнями
    limb((0, -0.3, 2.04), (0, -0.3, 3.2), 0.04, 0.03).color(white).obj("boat_mast", r)
    limb((-0.4, -0.3, 2.9), (0.4, -0.3, 2.9), 0.02, 0.02).color(white).obj("boat_spar", r)
    sphere(14, 8, 0.24).scale(1, 1, 0.45).move(0, -0.3, 2.35).color(white).obj("boat_radar", r, True)
    sphere(8, 6, 0.05).move(-0.4, -0.3, 2.95).color(M(0xff3030, 0.2)).obj("boat_lred", r, True)
    sphere(8, 6, 0.05).move(0.4, -0.3, 2.95).color(M(0x30ff60, 0.2)).obj("boat_lgreen", r, True)
    sphere(8, 6, 0.05).move(0, -0.3, 3.22).color(M(0xffffff, 0.2)).obj("boat_ltop", r, True)
    poly([(0, 3.05), (0.5, 2.98), (0, 2.9)], "xz", -0.3, 0.01).color(M(0xff8a2a, 0.5)).obj("boat_pennant", r)
    # леєри
    rail = M(0xd8dde0, 0.3, 0.8)
    for s in (-1, 1):
        prev = None
        for y in [lerp(-2.9, 3.15, i / 9) for i in range(10)]:
            w, hd, _ = at(y)
            p0 = (s * (w * 1.03 - 0.06), y, hd)
            p1 = (s * (w * 1.03 - 0.06), y, hd + 0.5)
            limb(p0, p1, 0.018, 0.018, 5).color(rail).obj("boat_post", r)
            if prev:
                limb(prev, p1, 0.016, 0.016, 5).color(rail).obj("boat_rail", r)
                limb((prev[0], prev[1], prev[2] - 0.25), (p1[0], p1[1], p1[2] - 0.25), 0.012, 0.012, 5).color(rail).obj("boat_rail2", r)
            prev = p1
    # кран-балка над кошиком (кінчик у (−3.2, 1.6, 2.45) → у грі (−3.2, 2.45, −1.6))
    yel = M(0xf2c230, 0.45)
    limb((-1.1, 1.6, 0.85), (-1.1, 1.6, 2.85), 0.07, 0.06).color(yel).obj("boat_davit", r)
    limb((-1.1, 1.6, 2.8), (-3.2, 1.6, 2.6), 0.055, 0.045).color(yel).obj("boat_arm", r)
    limb((-1.1, 1.6, 1.9), (-2.2, 1.6, 2.68), 0.03, 0.03).color(yel).obj("boat_brace", r)
    torus(0.1, 0.025, 14, 5).rot("X", math.pi / 2).move(-3.2, 1.6, 2.5).color(M(0x444c52, 0.4, 0.6)).obj("boat_pulley", r)
    cyl(12, 0.16, depth=0.4).rot("Y", math.pi / 2).move(-0.75, 1.6, 1.05).color(M(0x3b4a55, 0.5)).obj("boat_winch", r, True)
    cyl(12, 0.19, depth=0.28).rot("Y", math.pi / 2).move(-0.75, 1.6, 1.05).color(M(0xe8d27a, 0.8)).obj("boat_coil", r, True)
    # контейнери із зібраним сміттям на кормі
    for i, (x, y) in enumerate(((-0.45, 2.55), (0.4, 2.55), (0.4, 1.85))):
        box(0.62, 0.62, 0.6).move(x, y, 1.18).color(M(0x2f6fb5, 0.5)).obj("boat_bin", r)
        box(0.66, 0.66, 0.06).move(x, y, 1.5).color(M(0x3aa860, 0.5)).obj("boat_lid", r)
    ico(2, 0.38).xf(lambda c: (c.x * (1 + 0.15 * noise.noise(c * 5)), c.y * (1 + 0.15 * noise.noise(c * 5 + Vector((3, 0, 0)))),
                               c.z * 0.65)).move(-0.4, 1.75, 1.08) \
        .color(lambda f: [M(0xe85a4f), M(0x6fd08a), M(0xf2f6f8), M(0x2a6fd0)][f.index % 4]).obj("boat_haul", r)
    for s in (-1, 1):
        for y in (-1.6, 0.2, 1.9):
            w, hd, _ = at(y)
            cyl(10, 0.09, depth=0.45).move(s * (w + 0.1), y, hd - 0.45).color(white).obj("boat_fender", r, True)


# ---------------------------------------------------------------- сміття

def build_trash():
    r = root("trash_bottle")
    prof = [(0.0, 0.0), (0.11, 0.0), (0.13, 0.03), (0.13, 0.08), (0.13, 0.12), (0.13, 0.16), (0.13, 0.2), (0.13, 0.27),
            (0.13, 0.32), (0.11, 0.38), (0.05, 0.44), (0.045, 0.47), (0.05, 0.47), (0.05, 0.51), (0.0, 0.51)]
    b = lathe(prof, 14)

    def bcol(f):
        z = center(f).z
        if z > 0.465:
            return M(0x2a6fd0, 0.4)
        if 0.12 < z < 0.27:
            return M(0xf2f2f2, 0.5) if z < 0.2 else M(0xd83a3a, 0.5)
        return M(0x7fc8a0, 0.15)

    b.color(bcol).move(0, 0, -0.255).rot("Y", math.pi / 2).obj("bottle", r, True)

    r = root("trash_can")
    prof = [(0.0, 0.0), (0.085, 0.0), (0.1, 0.02), (0.1, 0.06), (0.1, 0.1), (0.1, 0.14), (0.1, 0.18), (0.1, 0.235),
            (0.088, 0.255), (0.085, 0.26), (0.0, 0.26)]

    def crush(c):
        k = 1 - 0.25 * math.exp(-((c.z - 0.13) / 0.05) ** 2) * max(0.0, c.x / 0.1)
        return (c.x * k, c.y, c.z)

    can = lathe(prof, 16).xf(crush)
    can.color(lambda f: M(0xc9ced2, 0.3, 0.8) if center(f).z < 0.025 or center(f).z > 0.235
              else (M(0xffffff, 0.4) if 0.1 < center(f).z < 0.14 else M(0xe23b3b, 0.35))) \
        .move(0, 0, -0.13).obj("can", r, True)

    r = root("trash_bag")
    rr = random.Random(11)
    bag = ico(2, 0.3)

    def crumple(c):
        n = noise.noise(c * 6) * 0.25 + noise.noise(c * 13 + Vector((5, 1, 2))) * 0.1
        return (c.x * (1.1 + n), c.y * (1.25 + n), c.z * (0.35 + n * 0.4))

    bag.xf(crumple).color(lambda f: M(0xc0d8e8, 0.3) if rr.random() < 0.15 else M(0xeef4f6, 0.3)).obj("bag", r, False)
    for s in (-1, 1):
        torus(0.08, 0.015, 10, 4).scale(1, 0.6, 1).rot("X", 0.8).move(s * 0.12, -0.32, 0.05).color(M(0xeef4f6, 0.3)).obj("bag_h", r)

    r = root("trash_tire")
    t = torus(0.34, 0.14, 28, 10)

    def tread(c):
        rad = math.hypot(c.x, c.y)
        a = math.atan2(c.y, c.x)
        if rad > 0.42:
            k = 1 + 0.05 * (1 if math.sin(a * 28 + (0.8 if c.z > 0 else 0)) > 0 else 0)
            return (c.x * k, c.y * k, c.z * 1.25)
        return (c.x, c.y, c.z * 1.25)

    t.xf(tread).color(lambda f: M(0x34363a, 0.8) if math.hypot(center(f).x, center(f).y) > 0.44 else M(0x232427, 0.8)).obj("tire", r, True)

    r = root("trash_rings")
    clear = M(0xe4eef2, 0.2)
    for i in range(3):
        for j in range(2):
            x, y = (i - 1) * 0.16, (j - 0.5) * 0.15
            torus(0.062, 0.011, 16, 5).scale(1.0, 0.85, 0.6).move(x, y, 0).color(clear).obj(f"rings_{i}{j}", r, True)
    for j in (-1, 0, 1):
        box(0.5, 0.018, 0.01).move(0, j * 0.075, 0).color(clear).obj(f"rings_bar{j}", r)

    r = root("trash_barrel")
    rust = [M(0xd9782f, 0.6), M(0xa3501f, 0.7), M(0x7a3a1a, 0.8)]
    rr = random.Random(12)
    bar = cyl(20, 0.33, depth=0.85)
    bar.color(lambda f: rust[0] if rr.random() < 0.6 else rust[1 + (rr.random() < 0.4)]).rot("Y", math.pi / 2).obj("barrel", r, True)
    for x in (-0.24, 0.24):
        torus(0.335, 0.02, 24, 4).rot("Y", math.pi / 2).move(x, 0, 0).color(rust[1]).obj("barrel_hoop", r)
    cyl(8, 0.04, depth=0.03).rot("Y", math.pi / 2).move(0.43, 0.15, 0.1).color(M(0x555555)).obj("barrel_bung", r)


# ---------------------------------------------------------------- рослини, корали, каміння

def build_flora():
    # Корали білі — гра тонує їх кольором екземпляра
    r = root("coral_branch")
    rr = random.Random(21)

    def branch(p, d, ln, rad, depth, i=[0]):
        q = p + d * ln
        col = lambda f: M(0xcfcfcf if center(f).z < 0.4 else 0xf4f4f4, 0.7)
        limb(p, q, rad, rad * 0.72, 6).color(col).obj(f"cb{i[0]}", r, True)
        i[0] += 1
        if depth == 0:
            sphere(6, 4, rad * 0.75).move(*q).color(M(0xffffff, 0.6)).obj(f"cbt{i[0]}", r, True)
            return
        for _ in range(2 + (rr.random() < 0.5)):
            ax = Vector((rr.uniform(-1, 1), rr.uniform(-1, 1), 0)).normalized()
            nd = (Matrix.Rotation(rr.uniform(0.35, 0.75), 3, ax) @ d).normalized()
            branch(q, nd, ln * rr.uniform(0.62, 0.8), rad * 0.7, depth - 1)

    branch(Vector((0, 0, 0)), Vector((0, 0, 1)), 0.5, 0.09, 3)

    r = root("coral_brain")
    br = ico(4, 0.5)

    def brain(c):
        if c.z < 0:
            return (c.x, c.y, 0.0)
        n = noise.noise(c * 4.0) + 0.5 * noise.noise(c * 8.0 + Vector((2, 7, 1)))
        ridge = abs(math.sin(n * 7.0))
        k = 1 - 0.12 * (1 - ridge) ** 2
        return (c.x * k, c.y * k, c.z * 0.72 * k)

    br.xf(brain).color(lambda f: M(0xf0f0f0, 0.8) if math.hypot(center(f).x, center(f).y, center(f).z / 0.72) > 0.47
                       else M(0xa8a8a8, 0.8)).obj("brain", r, True)

    r = root("coral_fan")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=14, y_segments=12, size=0.5)
    fan = Part(bm)
    fan.xf(lambda c: (c.x * 1.4, 0.0, (c.y + 0.5) * 1.1)).xf(lambda c: (c.x + noise.noise(c * 7) * 0.03, 0.04 * math.sin(c.x * 4),
                                                                         c.z + noise.noise(c * 9) * 0.03))
    for v in list(fan.bm.verts):
        if (v.co.x / 0.7) ** 2 + ((v.co.z - 0.62) / 0.6) ** 2 > 1.0 or v.co.z < 0.08:
            fan.bm.verts.remove(v)
    fan.color(M(0xf2f2f2, 0.7)).obj("fan", r, False, 0, 0.022)
    limb((0, 0, 0), (0, 0, 0.18), 0.04, 0.03, 6).color(M(0xd8d8d8, 0.7)).obj("fan_trunk", r, True)

    for idx, seed in enumerate((31, 32)):
        r = root(f"rock_{'ab'[idx]}")
        rr = random.Random(seed)
        off = Vector((rr.random() * 10, rr.random() * 10, rr.random() * 10))
        rock = ico(3, 1.0)

        def rshape(c, off=off):
            n = sum(noise.noise(c * (1.3 * 2 ** o) + off) * 0.5 ** o for o in range(4))
            v = c * (1 + 0.32 * n)
            return (v.x, v.y * 0.85, max(v.z, -0.35) * 0.7)

        greys = [M(0x6f7778, 0.9), M(0x7d8586, 0.9), M(0x656c6d, 0.9)]
        moss = [M(0x5f6b4a, 0.9), M(0x6e7a52, 0.9)]
        rock.xf(rshape).color(lambda f: rr.choice(moss) if f.normal.z > 0.6 else rr.choice(greys)).obj("rock", r, False)

    r = root("kelp")
    stipe = wavy_tube(5, 0.007, 0.004, 1.0, 16, lambda t: 0.05 * math.sin(t * 3))
    stipe.color(M(0x6b5a2a, 0.7)).obj("kelp_stipe", r, True)
    rr = random.Random(41)
    for i in range(10):
        z = 0.12 + i * 0.085
        s = 1 if i % 2 else -1
        x0 = 0.05 * math.sin(z * 3)
        ln = 0.2 + rr.random() * 0.08
        pts = []
        for k in range(7):
            u = k / 6
            pts.append((u * ln, 0.012 + 0.025 * math.sin(math.pi * u) + 0.004 * math.sin(u * 20)))
        pts += [(u * ln, -0.012 - 0.022 * math.sin(math.pi * u)) for u in (k / 6 for k in range(6, -1, -1))]
        leaf = poly(pts, "xz", 0, 0.003).rot("Y", -0.9).xf(lambda c, s=s: (c.x * s, c.y, c.z)).move(x0, 0, z)
        leaf.color(M(0x8a7a2a if i % 3 else 0x7a8a2e, 0.6)).obj(f"kelp_leaf{i}", r, False)
        sphere(6, 4, 0.012).move(x0 + s * 0.01, 0, z).color(M(0x9a8a3a, 0.5)).obj(f"kelp_float{i}", r, True)

    r = root("seagrass")
    rr = random.Random(51)
    greens = [M(0x4f8a3a, 0.6), M(0x6aa84a, 0.6), M(0x3f7a30, 0.6)]
    for i in range(9):
        a = TAU * i / 9 + rr.random() * 0.4
        h = 0.35 + rr.random() * 0.3
        bx, by = math.cos(a) * 0.05, math.sin(a) * 0.05
        pts = []
        for k in range(7):
            u = k / 6
            pts.append((0.012 * (1 - u * 0.7), u * h))
        pts += [(-x, z) for x, z in reversed(pts)]
        lean = rr.uniform(0.15, 0.5)
        blade = poly(pts, "xz", 0, 0.003).xf(lambda c, lean=lean, h=h: (c.x + lean * (c.z / h) ** 2 * 0.3, c.y, c.z))
        blade.rot("Z", a).move(bx, by, 0).color(greens[i % 3]).obj(f"grass{i}", r, False)


# ---------------------------------------------------------------- сітка-примара

def build_props():
    r = root("ghost_net")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=26, y_segments=16, size=0.5)
    net = Part(bm)
    net.xf(lambda c: (c.x * 4.6, 0.0, (c.y + 0.5) * 2.8))
    net.xf(lambda c: (c.x, math.sin(c.x * 1.3) * 0.25 + math.sin(c.z * 2 + c.x) * 0.15 + noise.noise(c * 2) * 0.1,
                      c.z - 0.25 * (1 - math.cos(c.x / 2.3 * math.pi / 2)) * (c.z / 2.8)))
    rr = random.Random(61)
    net.color(lambda f: M(0x5f7a4a, 0.8) if rr.random() < 0.25 else M(0x8a9a82, 0.8)).obj("net_mesh", r, False, 0, 0.018)
    for i in range(7):
        x = -2.3 + i * 4.6 / 6
        sphere(10, 6, 0.13).move(x, 0.25 * math.sin(x * 1.3), 2.8 - 0.25 * (1 - math.cos(x / 2.3 * math.pi / 2))) \
            .color(M(0xff7a2f, 0.5)).obj(f"net_float{i}", r, True)
        cyl(8, 0.05, depth=0.1).rot("Y", math.pi / 2).move(x, 0.25 * math.sin(x * 1.3), 0.0).color(M(0x3a3f44, 0.5)) \
            .obj(f"net_lead{i}", r)


# ---------------------------------------------------------------- станція: пилосос для сміття + заправка повітрям
# Точки прив'язки (у грі, осі three.js): вихід шланга (0.45, 2.0, -0.35), горловина (-0.45, 1.5, -0.2),
# клапани балонів (-0.2, 2.0, 0.85), маяк (1.0, 2.58, 0.55).

def build_station():
    r = root("station")
    steel, dark, yel = M(0x8e989e, 0.4, 0.7), M(0x2b343a, 0.6), M(0xf2c230, 0.5)
    blue, tank, white, green = M(0x2f6fb5, 0.45), M(0xf2d24a, 0.35), M(0xeef2f4, 0.4), M(0x3aa860, 0.4)
    # опори і платформа
    for sx in (-1, 1):
        for sy in (-1, 1):
            limb((sx * 0.95, sy * 0.95, 0.42), (sx * 1.15, sy * 1.15, 0.02), 0.06, 0.05, 8).color(dark).obj("st_leg", r, True)
            cyl(10, 0.2, depth=0.05).move(sx * 1.15, sy * 1.15, 0.025).color(dark).obj("st_pad", r)
    cyl(8, 1.45, depth=0.12).rot("Z", math.pi / 8).move(0, 0, 0.42).color(lambda f: steel if f.normal.z > 0.5 else dark).obj("st_deck", r)
    torus(1.45, 0.05, 32, 6).move(0, 0, 0.48)         .color(lambda f: yel if int((math.atan2(center(f).y, center(f).x) + 4) / 0.3) % 2 else dark).obj("st_rim", r)
    # воронка-пилосос з решіткою
    prof = [(0.22, 0.48), (0.3, 0.75), (0.82, 1.4), (0.9, 1.48), (0.85, 1.5), (0.78, 1.42), (0.26, 0.78), (0.18, 0.52), (0.22, 0.48)]
    fx, fy = -0.45, 0.2

    def funnel_col(f):
        c = center(f)
        outward = f.normal.x * c.x + f.normal.y * c.y > 0
        if not outward:
            return M(0x1a2126, 0.7)
        return yel if c.z > 1.28 else steel

    lathe(prof, 20).color(funnel_col).move(fx, fy, 0).obj("st_funnel", r, True)
    for yy in (-0.4, 0.0, 0.4):
        h = math.sqrt(0.8 ** 2 - yy ** 2)
        limb((fx - h, fy + yy, 1.46), (fx + h, fy + yy, 1.46), 0.025, 0.025, 6).color(dark).obj("st_grate", r)
    limb((fx, fy, 0.5), (fx, fy, 0.62), 0.12, 0.12).color(steel).obj("st_neck", r, True)
    limb((fx, fy, 0.62), (0.12, 0.35, 0.78), 0.11, 0.11).color(steel).obj("st_pipe", r, True)
    # насос, вихід угору до шланга
    box(0.7, 0.6, 0.6).move(0.45, 0.35, 0.78).color(blue).obj("st_pump", r)
    torus(0.2, 0.03, 18, 5).rot("X", math.pi / 2).move(0.45, 0.04, 0.78).color(dark).obj("st_fan", r)
    for a in range(3):
        box(0.38, 0.02, 0.03).rot("Y", a * math.pi / 3).move(0.45, 0.04, 0.78).color(dark).obj("st_fanbar", r)
    limb((0.45, 0.35, 1.08), (0.45, 0.35, 2.0), 0.13, 0.13).color(steel).obj("st_outlet", r, True)
    torus(0.15, 0.04, 16, 5).move(0.45, 0.35, 1.98).color(dark).obj("st_flange", r)
    # стійка з балонами повітря
    for i, x in enumerate((-0.55, -0.2, 0.15)):
        tube(14, 0.16, 0.16, 1.25, 4).move(x, -0.85, 0.5)             .color(lambda f: green if 1.45 < center(f).z < 1.58 else tank).obj(f"st_tank{i}", r, True)
        sphere(14, 8, 0.16).scale(1, 1, 0.6).move(x, -0.85, 1.75).color(tank).obj(f"st_dome{i}", r, True)
        limb((x, -0.85, 1.83), (x, -0.85, 1.95), 0.03, 0.03).color(steel).obj(f"st_valve{i}", r)
        torus(0.06, 0.012, 10, 4).move(x, -0.85, 1.92).color(M(0xd83a3a, 0.4)).obj(f"st_wheel{i}", r)
    limb((-0.6, -0.85, 1.95), (0.32, -0.85, 1.95), 0.04, 0.04).color(steel).obj("st_manifold", r)
    for z in (0.9, 1.5):
        limb((-0.78, -0.62, z), (0.38, -0.62, z), 0.025, 0.025).color(dark).obj("st_rack", r)
    hose = [(0.32, -0.85, 1.95), (0.55, -0.75, 1.7), (0.65, -0.55, 1.2), (0.78, -0.3, 1.35), (0.8, -0.2, 1.5)]
    for a, b in zip(hose, hose[1:]):
        limb(a, b, 0.025, 0.025, 6).color(dark).obj("st_reghose", r)
    box(0.08, 0.06, 0.06).move(0.8, -0.18, 1.52).color(dark).obj("st_mouth", r)
    cyl(16, 0.09, depth=0.03).rot("X", math.pi / 2).move(-0.2, -1.03, 1.95).color(white).obj("st_gauge", r)
    box(0.012, 0.012, 0.07).rot("Y", 0.6).move(-0.2, -1.05, 1.97).color(M(0xd83a3a, 0.4)).obj("st_needle", r)
    # маяк, щоб станцію було видно в каламутній воді
    limb((1.0, -0.55, 0.48), (1.0, -0.55, 2.5), 0.04, 0.035).color(steel).obj("st_mast", r)
    sphere(10, 6, 0.1).move(1.0, -0.55, 2.58).color(M(0xffb020, 0.2)).obj("st_beacon", r, True)
    torus(0.12, 0.012, 12, 4).move(1.0, -0.55, 2.58).color(dark).obj("st_cage", r)
    # табличка зі стрілкою «скидай сюди»
    limb((1.2, 0.3, 0.48), (1.2, 0.3, 1.0), 0.03, 0.03).color(dark).obj("st_post", r)
    box(0.05, 0.7, 0.5).move(1.2, 0.3, 1.2).color(blue).obj("st_panel", r)
    arrow = [(-0.08, 1.38), (0.08, 1.38), (0.08, 1.22), (0.18, 1.22), (0.0, 1.02), (-0.18, 1.22), (-0.08, 1.22)]
    poly([(y + 0.3, z) for y, z in arrow], "yz", 1.23, 0.01).color(white).obj("st_arrow", r)


# ---------------------------------------------------------------- кораловий риф: тварини

def build_moray():
    """Мурена: довге оливкове тіло в темних плямах, суцільний плавець уздовж спини."""
    r = root("moray")
    L = 1.8
    pw = lambda t: curve([(0, 0.0), (0.03, 0.035), (0.1, 0.06), (0.3, 0.07), (0.7, 0.06), (0.92, 0.035), (1.0, 0.004)], t)
    pt = lambda t: curve([(0, 0.0), (0.03, 0.035), (0.1, 0.075), (0.3, 0.09), (0.7, 0.08), (0.92, 0.05), (1.0, 0.01)], t)
    pb = lambda t: curve([(0, 0.0), (0.03, 0.03), (0.1, 0.065), (0.3, 0.08), (0.7, 0.07), (0.92, 0.04), (1.0, 0.01)], t)
    b = body(pw, pt, pb, L, 14, 30)
    b.color(countershade(L, 0, pt, pb, M(0x5d6b2a, 0.5), M(0x7c8a35, 0.5), M(0xb8b56a, 0.5), 0.3, -0.35,
                         spots(0.3, M(0x2b3014, 0.5), 31)))
    b.obj("moray_body", r, True)
    y = lambda t: (t - 0.5) * L
    fin = M(0x6b7a30, 0.5)
    top = [(y(t / 20), pt(t / 20) * 0.9) for t in range(2, 20)]
    poly(top + [(yy, z + 0.05) for yy, z in reversed(top)], "yz", 0, 0.01).color(fin).obj("moray_dorsal", r)
    bot = [(y(t / 20), -pb(t / 20) * 0.9) for t in range(10, 20)]
    poly(bot + [(yy, z - 0.035) for yy, z in reversed(bot)], "yz", 0, 0.01).color(fin).obj("moray_anal", r)
    for side in (-1, 1):
        eye(r, side * pw(0.07) * 0.8, y(0.07), pt(0.07) * 0.4, 0.016, 0xd9c27a, f"moray_eye{side}")
    # Прочинена паща
    poly([(y(0.0), -0.005), (y(0.06), -0.012), (y(0.06), -0.022)], "yz", 0, 0.05).color(M(0x2a1212, 0.6)).obj("moray_mouth", r)


def build_seahorse():
    """Морський коник: стоїть вертикально, хвіст закручений спіраллю, морда трубочкою на −Y."""
    r = root("seahorse")
    gold, band = M(0xf2b632, 0.45), M(0xd98a1a, 0.5)
    # Тулуб із «кільцями»
    pts = [(0.0, 0.42), (-0.01, 0.36), (-0.03, 0.28), (-0.035, 0.2), (-0.02, 0.12), (0.01, 0.05), (0.03, -0.02), (0.04, -0.09)]
    rad = [0.045, 0.05, 0.065, 0.07, 0.062, 0.05, 0.04, 0.032]
    c = 0.09
    for i in range(12):  # спіраль хвоста навколо (y=c, z=−0.13)
        a = math.pi + i * 0.62
        rr_ = 0.05 * (1 - i / 14)
        pts.append((c + math.cos(a) * rr_, -0.13 + math.sin(a) * rr_))
        rad.append(0.03 * (1 - i / 13) + 0.006)
    for i in range(len(pts) - 1):
        (y0, z0), (y1, z1) = pts[i], pts[i + 1]
        limb((0, y0, z0), (0, y1, z1), rad[i], rad[i + 1], 7).color(band if i % 2 else gold).obj(f"seahorse_seg{i}", r, True)
        sphere(7, 4, rad[i + 1]).color(gold).move(0, y1, z1).obj(f"seahorse_joint{i}", r, True)
    # Голова, морда, корона
    sphere(12, 8, 0.5).scale(0.09, 0.12, 0.1).rot("X", 0.5).move(0, -0.03, 0.44).color(gold).obj("seahorse_head", r, True)
    limb((0, -0.08, 0.43), (0, -0.2, 0.39), 0.024, 0.018, 8).color(band).obj("seahorse_snout", r, True)
    cyl(6, 0.022, 0.006, 0.07).move(0, 0.0, 0.52).color(band).obj("seahorse_crown", r)
    # Спинний плавець
    poly([(0.04, 0.24), (0.09, 0.27), (0.1, 0.18), (0.05, 0.15)], "yz", 0, 0.008).color(M(0xffe08a, 0.4)).obj("seahorse_fin", r)
    for side in (-1, 1):
        eye(r, side * 0.04, -0.06, 0.46, 0.018, 0x3a2a10, f"seahorse_eye{side}")


def build_reef_shark():
    """Рифова акула: сіра, з білими кінчиками плавців і зябровими щілинами."""
    white = M(0xf4f6f7, 0.4)

    def extra(r, L, y0, pw, pt, pb):
        # Білий кінчик спинного плавця
        poly([(y0 - 0.13 * L, pt(0.4) + 0.27), (y0 - 0.09 * L, pt(0.42) + 0.33), (y0 - 0.06 * L, pt(0.44) + 0.25)], "yz", 0, 0.014) \
            .color(white).obj("shark_tip", r)
        # Другий спинний плавець
        yb = y0 + 0.22 * L
        poly([(yb, pt(0.72) * 0.85), (yb + 0.08, pt(0.74) + 0.09), (yb + 0.14, pt(0.76) * 0.85)], "yz", 0, 0.012) \
            .color(M(0x6f7f8b, 0.45)).obj("shark_dorsal2", r)
        for side in (-1, 1):
            for i in range(4):
                t = 0.17 + i * 0.022
                box(0.006, 0.008, 0.09).move(side * pw(t) * 0.97, y0 + (t - 0.5) * L, 0.0).color(M(0x4b5964, 0.5)) \
                    .obj(f"shark_gill{i}{side}", r)

    make_fish("shark", dict(L=2.2, W=0.2, Ht=0.22, Hb=0.2, taper=0.8, top=0x6f7f8b, mid=0x9fadb7, belly=0xeef2f4, fin=0x6f7f8b,
                            tailc=0x6f7f8b, tail="shark", tl=0.55, th=0.36, split=0.1, dorsal=(0.33, 0.47, 0.32),
                            anal=(0.66, 0.74, 0.08), pect=0.25, eye=0.018, eye_t=0.1, iris=0x1a1a1a, extra=extra,
                            subsurf=1, seg=16, rings=14))


def build_manta():
    """Манта: широкі загострені крила, темна спина з білими «плечима», ріжки-лопаті попереду."""
    r = root("manta")
    p = sphere(28, 14, 0.5)

    def f(c):
        x, y, z = c.x, -c.z, c.y
        t = y + 0.5
        rad = math.hypot(x, z)
        dx, dz = (x / rad, z / rad) if rad > 1e-6 else (0.0, 0.0)
        R = 1.0 if rad > 1e-6 else 0.0
        wt = (0.3 + 1.9 * (t / 0.42) ** 0.7) if t < 0.42 else (2.2 * max(0.0, 1 - (t - 0.42) / 0.58) ** 1.6 + 0.12)
        th = 0.2 * math.sin(math.pi * t) ** 0.6 + 0.01
        nx = dx * wt * R
        nz = dz * th * (1 - 0.9 * abs(dx) ** 1.5) * R - 0.06 * (nx / 2.2) ** 2
        sweep = 0.45 * (abs(nx) / 2.2) ** 2  # кінчики крил відведені назад
        return (nx, y * 1.6 + sweep, nz)

    def col(fc):
        c = center(fc)
        if fc.normal.z < -0.2:
            return M(0xf2f4f5, 0.5)
        if -0.45 < c.y < -0.05 and 0.25 < abs(c.x) < 0.9:
            return M(0xdfe6ea, 0.5)
        return M(0x1f2a33, 0.5)

    p.xf(f).color(col).obj("manta_body", r, True)
    dark = M(0x1f2a33, 0.5)
    for side in (-1, 1):
        # Головні лопаті
        box(0.07, 0.32, 0.03).xf(lambda c: (c.x, c.y, c.z + 0.12 * (c.y + 0.16) ** 2)).move(side * 0.24, -0.92, -0.02) \
            .color(dark).obj("manta_lobe", r, True)
        eye(r, side * 0.32, -0.72, 0.02, 0.03, 0x10151a, f"manta_eye{side}")
    tube(6, 0.03, 0.004, 0.7, 3).rot("X", -math.pi / 2).move(0, 0.78, 0).color(dark).obj("manta_tail", r, True)


# ---------------------------------------------------------------- ламінарієвий ліс: тварини

def build_otter():
    """Морська видра: лежить на спині (черево вгору, +Z), лапки на грудях, морда на −Y."""
    r = root("otter")
    L = 1.1
    pw = lambda t: curve([(0, 0.0), (0.08, 0.1), (0.2, 0.15), (0.5, 0.19), (0.8, 0.15), (1.0, 0.05)], t)
    pt = lambda t: curve([(0, 0.0), (0.1, 0.09), (0.5, 0.15), (0.85, 0.1), (1.0, 0.03)], t)
    pb = lambda t: curve([(0, 0.0), (0.1, 0.08), (0.5, 0.13), (0.85, 0.08), (1.0, 0.03)], t)
    b = body(pw, pt, pb, L, 16, 14)
    b.color(countershade(L, 0, pt, pb, M(0x8a6a48, 0.8), M(0x6b4a2e, 0.8), M(0x5a3c24, 0.8), 0.2, -0.3)).obj("otter_body", r, True)
    face, dark = M(0xcbb89c, 0.8), M(0x2a1c12, 0.4)
    sphere(14, 9, 0.5).scale(0.28, 0.28, 0.24).move(0, -0.62, 0.05).color(lambda f: face if center(f).z > 0.02 else M(0x6b4a2e, 0.8)) \
        .obj("otter_head", r, True)
    sphere(8, 5, 0.035).color(dark).move(0, -0.75, 0.12).obj("otter_nose", r, True)
    for side in (-1, 1):
        eye(r, side * 0.06, -0.66, 0.15, 0.022, 0x1a120c, f"otter_eye{side}")
        sphere(6, 4, 0.03).color(M(0x5a3c24, 0.8)).move(side * 0.11, -0.56, 0.1).obj("otter_ear", r, True)
        sphere(8, 5, 0.045).color(M(0x4a3220, 0.8)).move(side * 0.06, -0.38, 0.17).obj("otter_paw", r, True)
        poly([(0, 0), (0.05, 0.02), (0.07, 0.16), (-0.02, 0.15)], "xy", 0, 0.015).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .move(side * 0.08, 0.5, 0.04).color(M(0x4a3220, 0.8)).obj("otter_foot", r)
    box(0.09, 0.32, 0.04).move(0, 0.68, 0.0).color(M(0x5a3c24, 0.8)).obj("otter_tail", r, True)


def build_seal():
    """Тюлень: сірий у темних цятках, великі очі, задні ласти назад."""
    r = root("seal")
    L = 1.6
    pw = lambda t: curve([(0, 0.0), (0.04, 0.06), (0.12, 0.13), (0.18, 0.12), (0.4, 0.21), (0.7, 0.17), (0.9, 0.08), (1.0, 0.03)], t)
    pt = lambda t: curve([(0, 0.0), (0.04, 0.06), (0.12, 0.13), (0.18, 0.12), (0.4, 0.2), (0.7, 0.16), (0.9, 0.07), (1.0, 0.03)], t)
    pb = lambda t: curve([(0, 0.0), (0.04, 0.05), (0.12, 0.11), (0.18, 0.11), (0.4, 0.2), (0.7, 0.15), (0.9, 0.07), (1.0, 0.03)], t)
    b = body(pw, pt, pb, L, 18, 16)
    b.color(countershade(L, 0, pt, pb, M(0x5c636b, 0.4), M(0x7a7f86, 0.4), M(0xb9bcbf, 0.45), 0.25, -0.3,
                         spots(0.15, M(0x3a3f45, 0.4), 41))).obj("seal_body", r, True, 1)
    fl = M(0x4a5058, 0.45)
    sphere(8, 5, 0.025).color(M(0x111111, 0.3)).move(0, -0.81, 0.0).obj("seal_nose", r, True)
    for side in (-1, 1):
        eye(r, side * 0.075, -0.67, 0.06, 0.03, 0x111111, f"seal_eye{side}")
        poly([(0, 0), (0.14, 0.06), (0.16, 0.14), (0.03, 0.08)], "xy", 0, 0.02).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .rot("Y", side * 0.5).move(side * 0.17, -0.3, -0.12).color(fl).obj("seal_fore", r)
        poly([(0, 0), (0.06, 0.02), (0.12, 0.26), (0.0, 0.24)], "xy", 0, 0.02).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .move(side * 0.02, 0.74, 0.0).color(fl).obj("seal_hind", r)


def build_urchin():
    """Морський їжак: приплюснута куля з голками."""
    r = root("urchin")
    sphere(14, 8, 0.3).scale(1, 1, 0.7).move(0, 0, 0.12).color(M(0x4b1a5a, 0.6)).obj("urchin_body", r, True)
    rr = random.Random(51)
    spine = [M(0x6b2a7a, 0.5), M(0x3a1046, 0.5)]
    for i in range(46):
        # Рівномірно по верхній півсфері (спіраль Фібоначчі)
        k = (i + 0.5) / 46
        ph = math.acos(1 - k)
        th = i * 2.39996
        n = Vector((math.sin(ph) * math.cos(th), math.sin(ph) * math.sin(th), math.cos(ph)))
        p0 = Vector((n.x * 0.29, n.y * 0.29, n.z * 0.2 + 0.12))
        p1 = p0 + n * (0.2 + rr.random() * 0.08)
        limb(tuple(p0), tuple(p1), 0.013, 0.002, 4).color(spine[i % 2]).obj(f"urchin_spine{i}", r)


# ---------------------------------------------------------------- ламінарієвий ліс: сміття

def build_kelp_trash():
    # Рибальський поплавок-буй із мотузкою
    r = root("trash_buoy")
    sphere(14, 9, 0.18).scale(1, 1, 1.15).color(lambda f: M(0xf5f5f5, 0.4) if abs(center(f).z) < 0.04 else M(0xff6a1a, 0.4)) \
        .obj("buoy", r, True)
    torus(0.05, 0.01, 10, 4).rot("X", math.pi / 2).move(0, 0, 0.22).color(M(0xd8c690, 0.8)).obj("buoy_loop", r)
    limb((0, 0, 0.26), (0.18, 0.06, 0.12), 0.01, 0.01, 5).color(M(0xd8c690, 0.8)).obj("buoy_rope", r)

    # Пластиковий ящик для риби
    r = root("trash_crate")
    blue, dark = M(0x2e86de, 0.5), M(0x1b4f86, 0.6)
    box(0.6, 0.4, 0.02).move(0, 0, 0.01).color(blue).obj("crate_base", r)
    for sx, sy, w, d in ((0, 0.19, 0.6, 0.02), (0, -0.19, 0.6, 0.02), (0.29, 0, 0.02, 0.4), (-0.29, 0, 0.02, 0.4)):
        box(w, d, 0.2).move(sx, sy, 0.1).color(blue).obj("crate_wall", r)
        for z in (0.07, 0.13):  # прорізи-ручки
            box(w * 0.6 if w > d else 0.024, d * 0.6 if d > w else 0.024, 0.025).move(sx * 1.02, sy * 1.02, z) \
                .color(dark).obj("crate_slot", r)


# ---------------------------------------------------------------- кораловий риф: сміття

def build_reef_trash():
    # Клубок волосіні з поплавцем
    r = root("trash_line")
    rr = random.Random(21)
    for i in range(8):
        col = M(0xff8a2a, 0.4) if i % 4 == 0 else M(0x9ee6dc, 0.2)
        torus(0.09 + rr.random() * 0.07, 0.006, 20, 3).scale(1, 0.6 + rr.random() * 0.5, 1) \
            .rot("X", rr.random() * 3).rot("Y", rr.random() * 3).rot("Z", rr.random() * 3).color(col).obj(f"line_{i}", r)
    sphere(10, 6, 0.045).color(lambda f: M(0xe23b3b, 0.4) if center(f).z > 0 else M(0xf5f5f5, 0.4)).move(0.16, 0.05, 0.02) \
        .obj("line_float", r, True)

    # Шльопанець
    r = root("trash_flipflop")
    ys = [-0.15 + i * 0.3 / 14 for i in range(15)]
    w = lambda y: 0.04 + 0.012 * math.cos((y + 0.15) / 0.3 * TAU) + 0.008 * (y / 0.15)
    w = lambda y, w0=w: w0(y) * math.sqrt(max(0.05, 1 - (y / 0.155) ** 8))
    outline = [(w(y), y) for y in ys] + [(-w(y), y) for y in reversed(ys)]
    poly(outline, "xy", 0.012, 0.024).color(lambda f: M(0x35b6ff, 0.6) if f.normal.z > 0.5 else M(0x1f5f99, 0.7)) \
        .obj("flipflop_sole", r)
    strap = M(0xf5f5f5, 0.4)
    post = (0, -0.08, 0.03)
    for side in (-1, 1):
        limb(post, (side * 0.035, 0.0, 0.045), 0.008, 0.008, 6).color(strap).obj("flipflop_strap", r, True)
        limb((side * 0.035, 0.0, 0.045), (side * 0.045, 0.03, 0.02), 0.008, 0.008, 6).color(strap).obj("flipflop_strap2", r, True)

    # Флакон крему від засмаги
    r = root("trash_sunscreen")
    prof = [(0.0, 0.0), (0.05, 0.0), (0.06, 0.015), (0.064, 0.06), (0.064, 0.15), (0.058, 0.18), (0.035, 0.2), (0.03, 0.205),
            (0.035, 0.205), (0.035, 0.245), (0.0, 0.245)]

    def scol(f):
        z = center(f).z
        if z > 0.2:
            return M(0x2a8fd8, 0.4)
        if 0.06 < z < 0.13:
            return M(0xfffbe8, 0.5)
        return M(0xffb020, 0.35)

    lathe(prof, 16).scale(1.0, 0.6, 1.0).color(scol).move(0, 0, -0.12).rot("Y", math.pi / 2).obj("sunscreen", r, True)
    sphere(8, 5, 0.022).color(M(0xff6a00, 0.4)).move(0.0, -0.035, 0.0).obj("sunscreen_logo", r, True)


# ---------------------------------------------------------------- гавань: тварини

def build_octopus():
    """Восьминіг: голова з мантією, вісім щупалець розкинуті по дну й закручені на кінчиках."""
    r = root("octopus")
    skin, dark, light = M(0xc0583c, 0.6), M(0x8e3c26, 0.6), M(0xf0b49a, 0.6)
    sphere(16, 10, 0.5).scale(0.34, 0.44, 0.32).rot("X", -0.6).move(0, 0.2, 0.36) \
        .color(lambda f: dark if center(f).z > 0.48 else skin).obj("octopus_mantle", r, True)
    sphere(14, 8, 0.5).scale(0.32, 0.28, 0.24).move(0, -0.05, 0.18).color(skin).obj("octopus_head", r, True)
    for side in (-1, 1):
        eye(r, side * 0.11, -0.12, 0.27, 0.034, 0xd9b84a, f"octopus_eye{side}")
    for i in range(8):
        a = TAU * (i + 0.5) / 8
        sgn = 1 if i % 2 else -1
        pts, rad = [], []
        for k in range(12):
            u = k / 11
            ang = a + sgn * 1.1 * u ** 2.5
            rr_ = 0.1 + 0.62 * u - 0.12 * u ** 4
            pts.append((math.cos(ang) * rr_, math.sin(ang) * rr_, 0.1 * (1 - u) ** 2 + 0.03 + 0.06 * u ** 3))
            rad.append(0.07 * (1 - u) + 0.008)
        sweep(pts, rad, 6).color(lambda f: light if f.normal.z < -0.3 else skin).obj(f"octopus_arm{i}", r, True)


def build_starfish():
    """Морська зірка: п'ять товстих променів у пухирцях."""
    r = root("starfish")
    orange, bump = M(0xe8662a, 0.7), M(0xf6b05a, 0.6)
    rr = random.Random(71)
    sphere(12, 6, 0.5).scale(0.18, 0.18, 0.08).move(0, 0, 0.04).color(orange).obj("starfish_disc", r, True)
    for i in range(5):
        a = TAU * i / 5 + 0.3
        pts = [(math.cos(a) * d, math.sin(a) * d, 0.035 + 0.01 * math.sin(d * 9)) for d in (0.0, 0.08, 0.16, 0.23, 0.29)]
        sweep(pts, [0.05, 0.045, 0.035, 0.022, 0.008], 6).scale(1, 1, 0.75).color(orange).obj(f"starfish_arm{i}", r, True)
        for k in range(4):
            d = 0.06 + k * 0.055
            sphere(5, 3, 0.012).move(math.cos(a) * d, math.sin(a) * d, 0.065 - k * 0.008).color(bump).obj(f"starfish_b{i}{k}", r, True)


def build_conger():
    """Морський вугор: довгий сіро-бурий, світле черево, грудні плавці, суцільний плавець уздовж спини."""
    r = root("conger")
    L = 2.0
    pw = lambda t: curve([(0, 0.0), (0.03, 0.04), (0.1, 0.07), (0.3, 0.08), (0.7, 0.065), (0.92, 0.035), (1.0, 0.004)], t)
    pt = lambda t: curve([(0, 0.0), (0.03, 0.035), (0.1, 0.075), (0.3, 0.09), (0.7, 0.075), (0.92, 0.045), (1.0, 0.01)], t)
    pb = lambda t: curve([(0, 0.0), (0.03, 0.03), (0.1, 0.065), (0.3, 0.08), (0.7, 0.065), (0.92, 0.035), (1.0, 0.01)], t)
    b = body(pw, pt, pb, L, 14, 30)
    b.color(countershade(L, 0, pt, pb, M(0x4a4e52, 0.45), M(0x6e6a5e, 0.45), M(0xd6d2c4, 0.5), 0.25, -0.3)).obj("conger_body", r, True)
    y = lambda t: (t - 0.5) * L
    fin = M(0x3c4044, 0.5)
    edge = M(0x1c1e20, 0.5)
    top = [(y(t / 20), pt(t / 20) * 0.9) for t in range(5, 20)]
    poly(top + [(yy, z + 0.045) for yy, z in reversed(top)], "yz", 0, 0.01).color(fin).obj("conger_dorsal", r)
    poly([(yy, z + 0.045) for yy, z in top[::3]] + [(yy, z + 0.055) for yy, z in reversed(top[::3])], "yz", 0, 0.012) \
        .color(edge).obj("conger_edge", r)
    bot = [(y(t / 20), -pb(t / 20) * 0.9) for t in range(9, 20)]
    poly(bot + [(yy, z - 0.035) for yy, z in reversed(bot)], "yz", 0, 0.01).color(fin).obj("conger_anal", r)
    for side in (-1, 1):
        eye(r, side * pw(0.07) * 0.8, y(0.065), pt(0.07) * 0.45, 0.022, 0x8fa0a8, f"conger_eye{side}")
        poly([(0, 0), (0.07, 0.02), (0.08, 0.07), (0.01, 0.05)], "xy", 0, 0.01).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .move(side * pw(0.16), y(0.15), -0.01).color(fin).obj("conger_pect", r)
    poly([(y(0.0), -0.004), (y(0.065), -0.014), (y(0.065), -0.026)], "yz", 0, 0.05).color(M(0x2a1a1a, 0.6)).obj("conger_mouth", r)


# ---------------------------------------------------------------- западина: світні тварини
# Грані з M(..., glow=1) у грі світяться власним кольором навіть у темряві.

def build_angler():
    """Риба-вудильник: кругле темне тіло, паща з іклами, над головою «вудка» зі світним вогником."""
    r = root("angler")
    L = 1.0
    pw = lambda t: curve([(0, 0.0), (0.04, 0.24), (0.22, 0.36), (0.48, 0.3), (0.76, 0.13), (1.0, 0.04)], t)
    pt = lambda t: curve([(0, 0.0), (0.05, 0.14), (0.26, 0.36), (0.52, 0.28), (0.78, 0.12), (1.0, 0.04)], t)
    pb = lambda t: curve([(0, 0.0), (0.03, 0.3), (0.2, 0.36), (0.5, 0.24), (0.78, 0.1), (1.0, 0.03)], t)
    skin, back = M(0x4a3a34, 0.8), M(0x2a201d, 0.8)
    rr = random.Random(101)
    body(pw, pt, pb, L, 20, 14).color(lambda f: back if center(f).z > 0.12 else (M(0x5c4a40, 0.8) if rr.random() < 0.2 else skin)) \
        .obj("angler_body", r, True)
    # Роззявлена паща: темно-червона, нижня щелепа виступає вперед; ікла в два ряди
    sphere(16, 8, 0.5).scale(0.42, 0.12, 0.3).move(0, -0.5, -0.04).color(M(0x4a1418, 0.6)).obj("angler_mouth", r, True)
    tooth = M(0xeee8d6, 0.3)
    for i in range(9):
        a = (i - 4) / 4
        x = a * 0.18
        y = -0.55 + 0.08 * a * a
        cyl(5, 0.014, 0.0, 0.09).move(x, y, -0.16 + 0.045).color(tooth).obj("angler_tooth_lo", r)
        if i % 2 == 0:
            cyl(5, 0.012, 0.0, 0.07).rot("X", math.pi).move(x, y + 0.02, 0.1 - 0.035).color(tooth).obj("angler_tooth_up", r)
    for side in (-1, 1):
        eye(r, side * 0.2, -0.32, 0.2, 0.03, 0x9fb8a8, f"angler_eye{side}")
        poly([(0, 0), (0.14, 0.04), (0.16, 0.12), (0.03, 0.1)], "xy", 0, 0.01).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .rot("Y", side * 0.4).move(side * 0.3, 0.0, -0.1).color(back).obj("angler_pect", r)
    poly([(0.45, 0.02), (0.62, 0.16), (0.66, 0.0), (0.62, -0.16), (0.45, -0.02)], "yz", 0, 0.012).color(back).obj("angler_tail", r)
    # «Вудка» (видозмінений промінь спинного плавця) і світна приманка на кінці
    rod = [(0, -0.26, 0.34), (0, -0.32, 0.5), (0, -0.44, 0.62), (0, -0.6, 0.62), (0, -0.7, 0.54)]
    sweep(rod, [0.016, 0.014, 0.012, 0.01, 0.008], 5).color(back).obj("angler_rod", r, True)
    sphere(12, 8, 0.055).move(0, -0.72, 0.5).color(M(0xbff8ff, 0.3, glow=1.0)).obj("angler_lure", r, True)
    for k in range(3):
        a = TAU * k / 3
        cyl(4, 0.006, 0.0, 0.05).rot("X", math.pi).move(math.cos(a) * 0.02, -0.72 + math.sin(a) * 0.02, 0.43) \
            .color(M(0x7fe8ff, 0.3, glow=1.0)).obj("angler_lure_tip", r)


def build_squid():
    """Кальмар: мантія з плавцями пливе вперед, руки й два довгі щупальця тягнуться позаду; знизу — світні фотофори."""
    r = root("squid")
    skin, spot, light = M(0xc8503a, 0.5), M(0x8e2e22, 0.5), M(0xf0b8a0, 0.5)
    rr = random.Random(103)
    prof = [(0.0, 0.0), (0.035, 0.04), (0.07, 0.12), (0.095, 0.26), (0.105, 0.42), (0.1, 0.56), (0.09, 0.6)]
    lathe(prof, 14).rot("X", -math.pi / 2).move(0, -0.62, 0) \
        .color(lambda f: light if center(f).z < -0.07 else (spot if rr.random() < 0.25 else skin)).obj("squid_mantle", r, True)
    for side in (-1, 1):
        poly([(0, -0.6), (0.2, -0.44), (0.05, -0.3), (0, -0.32)], "xy", 0, 0.01).xf(lambda c, s=side: (c.x * s, c.y, c.z)) \
            .color(skin).obj("squid_fin", r)
    sphere(12, 8, 0.5).scale(0.17, 0.2, 0.15).move(0, 0.07, 0).color(skin).obj("squid_head", r, True)
    for side in (-1, 1):
        eye(r, side * 0.075, 0.07, 0.02, 0.045, 0x2a2a3a, f"squid_eye{side}")
    for i in range(8):
        a = TAU * (i + 0.5) / 8
        ox, oz = math.cos(a) * 0.05, math.sin(a) * 0.05
        pts = [(ox * (1 + u * 1.5) + 0.01 * math.sin(u * 7 + i), 0.14 + u * 0.32, oz * (1 + u * 1.5)) for u in (k / 7 for k in range(8))]
        sweep(pts, [0.02 - 0.016 * k / 7 for k in range(8)], 5).color(skin).obj(f"squid_arm{i}", r, True)
    for side in (-1, 1):
        pts = [(side * (0.02 + 0.03 * u), 0.14 + u * 0.62, -0.02 + 0.03 * math.sin(u * 6)) for u in (k / 9 for k in range(10))]
        sweep(pts, [0.009] * 9 + [0.004], 4).color(skin).obj("squid_tentacle", r, True)
        sphere(8, 5, 0.5).scale(0.04, 0.09, 0.025).move(side * 0.05, 0.72, 0.0).color(spot).obj("squid_club", r, True)
    glow = M(0x5fd0ff, 0.3, glow=1.0)
    for k in range(7):
        y = -0.5 + k * 0.08
        for side in (-1, 1):
            sphere(6, 4, 0.013).move(side * 0.05, y, -0.08 + 0.01 * k / 7).color(glow).obj("squid_photo", r, True)


def build_glow_jelly():
    """Світна медуза (атола): темно-червоний дзвін, синє світне кільце по краю, червоні щупальця."""
    r = root("jelly_glow")

    def bell(c):
        x, y, z = c.x, c.y, c.z
        rad = math.hypot(x, y)
        a = math.atan2(y, x)
        if z < 0:
            z = 0.08 * (1 - (rad / 0.5) ** 2)
        k = 1 + 0.07 * math.sin(a * 12) * (1 - smooth(0.0, 0.1, z))
        return (x * k, y * k, z * 0.7)

    sphere(24, 12, 0.5).xf(bell).color(lambda f: M(0x8a1c2e, 0.3) if center(f).z > 0.18 else M(0x5a0f1e, 0.3)) \
        .obj("gjelly_bell", r, True)
    torus(0.15, 0.06, 16, 6).move(0, 0, 0.3).scale(1, 1, 0.6).color(M(0xb02a3e, 0.3)).obj("gjelly_crown", r, True)
    torus(0.47, 0.022, 32, 5).move(0, 0, 0.03).color(M(0x6fe8ff, 0.3, glow=1.0)).obj("gjelly_ring", r, True)
    for i in range(12):
        a = TAU * i / 12
        sphere(6, 4, 0.03).move(math.cos(a) * 0.36, math.sin(a) * 0.36, 0.16).color(M(0x8ff4ff, 0.3, glow=1.0)).obj("gjelly_dot", r, True)
    for i in range(16):
        a = TAU * i / 16
        ln = 0.9 if i % 4 else 1.6
        wavy_tube(4, 0.012, 0.004, ln, 10, lambda t, a=a: 0.05 * math.sin(t * 7 + a * 3)) \
            .rot("X", math.pi).move(math.cos(a) * 0.45, math.sin(a) * 0.45, 0.02).color(M(0x9a2436, 0.3)).obj("gjelly_tent", r, True)


def build_seapen():
    """Морське перо: колонія поліпів на стрижні, світиться зеленим — орієнтир у темряві западини."""
    r = root("seapen")
    stalk, leaf = M(0xe6d6be, 0.6), M(0x7fffc8, 0.4, glow=1.0)
    sphere(10, 6, 0.5).scale(0.07, 0.07, 0.1).color(stalk).obj("seapen_bulb", r, True)
    limb((0, 0, 0.02), (0, 0, 1.0), 0.03, 0.012, 6).color(stalk).obj("seapen_stalk", r, True)
    for k in range(11):
        z = 0.32 + k * 0.064
        w = 0.16 * math.sin(math.pi * (k + 1) / 12) + 0.03
        for side in (-1, 1):
            poly([(0, 0), (w, 0.05), (w * 0.9, 0.09), (0, 0.035)], "xz", 0, 0.008) \
                .xf(lambda c, s=side: (c.x * s, c.y, c.z)).rot("Z", k * 0.12).move(0, 0, z).color(leaf).obj("seapen_leaf", r)


# ---------------------------------------------------------------- западина: сміття

def build_trench_trash():
    # Загублена краболовка: дротяний каркас, сітка й лійка-вхід
    r = root("trash_trap")
    rust, net = M(0x6a4a30, 0.8, 0.3), M(0x4a7a5a, 0.8)
    for z in (0.0, 0.3):
        torus(0.26, 0.012, 20, 4).move(0, 0, z).color(rust).obj("trap_ring", r)
    for i in range(8):
        a = TAU * i / 8
        limb((math.cos(a) * 0.26, math.sin(a) * 0.26, 0), (math.cos(a) * 0.26, math.sin(a) * 0.26, 0.3), 0.01, 0.01, 4) \
            .color(rust).obj("trap_bar", r)
    tube(16, 0.255, 0.255, 0.3, 5, caps=False).color(net).obj("trap_net", r, False, 0, 0.006)
    tube(10, 0.12, 0.05, 0.14, 2, caps=False).move(0, 0, 0.17).color(net).obj("trap_funnel", r, False, 0, 0.006)
    limb((0.26, 0, 0.3), (0.5, 0.1, 0.36), 0.012, 0.012, 4).color(M(0xd8c690, 0.8)).obj("trap_rope", r)

    # Хімічна світлова паличка з ярусного лову: світиться зеленим навіть у темряві; лежить на боці
    r = root("trash_lightstick")
    cyl(10, 0.024, depth=0.2).rot("Y", math.pi / 2).color(M(0x8dff6a, 0.3, glow=1.0)).obj("stick_body", r, True)
    for x in (-0.105, 0.105):
        cyl(10, 0.027, depth=0.025).rot("Y", math.pi / 2).move(x, 0, 0).color(M(0x2a3a2a, 0.5)).obj("stick_cap", r, True)
    torus(0.018, 0.005, 8, 4).rot("X", math.pi / 2).move(0.135, 0, 0).color(M(0x2a3a2a, 0.5)).obj("stick_loop", r)


# ---------------------------------------------------------------- гавань: важке сміття, нафта, надувний мішок
# Ці моделі в реальному розмірі (у грі не множаться на 1.6, як дрібне сміття). Початок координат — на дні.
# Авто й контейнер світлі: гра фарбує кожен екземпляр своїм кольором.

def build_heavy():
    rr = random.Random(81)
    r = root("heavy_car")
    paint = [M(0xe6e6e6, 0.5), M(0xd2d2d2, 0.55)]
    rust = [M(0x8a5a3a, 0.9), M(0xa06a40, 0.9)]
    glass = M(0x23363c, 0.2)
    # Профіль збоку (y — від переду до заду, z — висота) двома опуклими частинами: кузов і салон
    lower = [(-2.1, 0.32), (-1.6, 0.3), (1.6, 0.3), (2.12, 0.42), (2.05, 0.95), (1.3, 1.0), (-0.9, 0.98), (-1.3, 0.9), (-2.12, 0.72)]
    cabin = [(-0.9, 0.96), (1.3, 0.98), (0.72, 1.44), (-0.38, 1.42)]

    def car_col(f):
        n = f.normal
        if 0.3 < n.z < 0.92 and abs(n.y) > 0.4:
            return glass
        if n.z > 0.5 and rr.random() < 0.25:
            return rust[0]
        return rr.choice(rust) if rr.random() < 0.18 else rr.choice(paint)

    poly(lower, "yz", 0, 1.74).center_x().outward().color(car_col).obj("car_body", r)
    poly(cabin, "yz", 0, 1.6).center_x().outward().color(car_col).obj("car_cabin", r)
    for side in (-1, 1):
        poly([(-0.8, 1.02), (0.2, 1.02), (0.2, 1.37), (-0.42, 1.37)], "yz", side * 0.81, 0.02).color(glass).obj("car_win", r)
        poly([(0.3, 1.02), (1.12, 1.02), (0.78, 1.36), (0.3, 1.36)], "yz", side * 0.81, 0.02).color(glass).obj("car_win2", r)
        for yy in (-1.32, 1.3):
            cyl(14, 0.34, depth=0.24).rot("Y", math.pi / 2).move(side * 0.8, yy, 0.34).color(M(0x26282a, 0.9)).obj("car_tire", r, True)
            cyl(10, 0.2, depth=0.26).rot("Y", math.pi / 2).move(side * 0.8, yy, 0.34).color(M(0x8a8e90, 0.5, 0.6)).obj("car_rim", r)
        box(0.3, 0.06, 0.14).move(side * 0.58, -2.12, 0.62).color(M(0xf2f0d8, 0.3)).obj("car_light", r)
        box(0.28, 0.06, 0.12).move(side * 0.62, 2.12, 0.78).color(M(0xb82a22, 0.4)).obj("car_tail", r)
    box(1.8, 0.14, 0.16).move(0, -2.14, 0.36).color(M(0x3a3c3e, 0.7)).obj("car_bumper", r)
    box(1.8, 0.14, 0.16).move(0, 2.16, 0.4).color(M(0x3a3c3e, 0.7)).obj("car_bumper2", r)
    for i in range(7):  # водорості на даху й капоті
        x, yy = rr.uniform(-0.6, 0.6), rr.uniform(-1.6, 0.6)
        zz = 1.45 if yy > -0.38 else 0.93
        sphere(8, 4, 0.5).scale(rr.uniform(0.15, 0.3), rr.uniform(0.15, 0.3), 0.05).move(x, yy, zz) \
            .color(M(0x5a6e3a, 0.8)).obj("car_algae", r, True)

    r = root("heavy_container")
    base = [M(0xe8e8e8, 0.6), M(0xdcdcdc, 0.6)]
    frame = M(0xb4b4b4, 0.6)
    W, Lc, H = 2.44, 6.06, 2.59
    box(W - 0.12, Lc - 0.12, H - 0.12).move(0, 0, H / 2).color(lambda f: rr.choice(base) if rr.random() > 0.15 else rust[0]) \
        .obj("cont_core", r)
    for side in (-1, 1):
        for i in range(24):
            yy = -Lc / 2 + 0.3 + i * (Lc - 0.6) / 23
            box(0.08, 0.13, H - 0.36).move(side * (W / 2 - 0.03), yy, H / 2) \
                .color(rust[1] if rr.random() < 0.12 else base[i % 2]).obj("cont_rib", r)
    for i in range(7):  # ребра на торці без дверей
        box(0.15, 0.08, H - 0.36).move(-W / 2 + 0.3 + i * (W - 0.6) / 6, -Lc / 2 + 0.03, H / 2).color(base[0]).obj("cont_end", r)
    # рама: поздовжні й поперечні балки, кутові фітинги
    for z in (0.08, H - 0.08):
        for side in (-1, 1):
            box(0.16, Lc, 0.16).move(side * (W / 2 - 0.08), 0, z).color(frame).obj("cont_rail", r)
        for yy in (-Lc / 2 + 0.08, Lc / 2 - 0.08):
            box(W, 0.16, 0.16).move(0, yy, z).color(frame).obj("cont_beam", r)
    for sx in (-1, 1):
        for yy in (-Lc / 2 + 0.08, Lc / 2 - 0.08):
            box(0.16, 0.16, H).move(sx * (W / 2 - 0.08), yy, H / 2).color(frame).obj("cont_post", r)
    # двері з запірними штангами
    for sx in (-1, 1):
        box(W / 2 - 0.12, 0.05, H - 0.3).move(sx * W / 4, Lc / 2 + 0.01, H / 2).color(base[1]).obj("cont_door", r)
        for k in (0.25, 0.75):
            x = sx * W / 2 * k
            limb((x, Lc / 2 + 0.06, 0.2), (x, Lc / 2 + 0.06, H - 0.2), 0.025, 0.025, 6).color(M(0x6a6a6a, 0.5, 0.6)).obj("cont_bar", r, True)
    for i in range(9):  # водорості на даху
        sphere(8, 4, 0.5).scale(rr.uniform(0.2, 0.45), rr.uniform(0.2, 0.6), 0.06).move(rr.uniform(-0.9, 0.9), rr.uniform(-2.6, 2.6), H) \
            .color(M(0x5a6e3a, 0.8)).obj("cont_algae", r, True)

    # Нафтова пляма: темна в'язка хмара з райдужними відблисками
    r = root("oil_slick")
    sheen = [M(0x4a3a6e, 0.2), M(0x2e5452, 0.2), M(0x6a5428, 0.2)]
    oil = M(0x15120e, 0.15)
    for i, (x, y, z, s) in enumerate(((0, 0, 0, 1.0), (0.9, 0.4, -0.05, 0.55), (-0.8, -0.5, 0.05, 0.6), (0.2, -0.9, 0.1, 0.45))):
        b = ico(3, 1.0)
        off = Vector((i * 3.1, i * 1.7, i * 2.3))
        b.xf(lambda c, off=off: c * (1 + 0.28 * noise.noise(c * 1.6 + off) + 0.08 * noise.noise(c * 5 + off)))
        b.scale(s, s, s * 0.5).move(x, y, z)
        b.color(lambda f: rr.choice(sheen) if f.normal.z > 0.55 and rr.random() < 0.3 else oil).obj(f"oil_{i}", r, True)

    # Надувний мішок для підйому: «крапля» догори дном, стропи сходяться до скоби внизу (початок координат)
    r = root("lift_bag")
    yel, band_ = M(0xffc21a, 0.5), M(0xff7a1a, 0.5)
    prof = [(0.0, 1.55), (0.22, 1.52), (0.42, 1.42), (0.54, 1.25), (0.56, 1.05), (0.5, 0.82), (0.38, 0.62), (0.3, 0.52), (0.28, 0.5),
            (0.0, 0.5)]
    lathe(list(reversed(prof)), 18).color(lambda f: band_ if 1.0 < center(f).z < 1.12 else yel).obj("lift_bag_body", r, True)
    for k in range(4):
        a = TAU * k / 4 + 0.4
        limb((math.cos(a) * 0.29, math.sin(a) * 0.29, 0.52), (0, 0, 0.06), 0.015, 0.015, 4).color(M(0x2a2a2a, 0.7)).obj("lift_strap", r)
    torus(0.06, 0.015, 10, 4).rot("X", math.pi / 2).move(0, 0, 0.04).color(M(0x9aa0a4, 0.4, 0.7)).obj("lift_shackle", r)


# ---------------------------------------------------------------- гавань: палі причалу й затонулий корабель

def build_piling():
    """Паля причалу: 12 м, низ закопаний у дно, верх над водою; мідії й балянуси під водою, зелень біля ватерлінії."""
    r = root("piling")
    rr = random.Random(91)
    wood = [M(0x5a4632, 0.9), M(0x4e3c2a, 0.9), M(0x66503a, 0.9)]
    cyl(10, 0.32, depth=12).move(0, 0, 6).color(lambda f: rr.choice(wood)).obj("piling_post", r, True)
    cyl(10, 0.36, depth=0.9).move(0, 0, 10.0).color(M(0x5f7a3a, 0.9)).obj("piling_algae", r, True)
    for i in range(46):
        a = rr.random() * TAU
        z = rr.uniform(0.6, 9.4)
        k = rr.random()
        if k < 0.6:
            sphere(6, 4, 0.5).scale(0.06, 0.12, 0.05).rot("Z", a).move(math.cos(a) * 0.34, math.sin(a) * 0.34, z) \
                .color(M(0x1f2a3a, 0.4)).obj("piling_mussel", r, True)
        else:
            cyl(6, 0.05, 0.02, 0.05).rot("Y", math.pi / 2).rot("Z", a).move(math.cos(a) * 0.33, math.sin(a) * 0.33, z) \
                .color(M(0xd8d2c0, 0.8)).obj("piling_barnacle", r)


# Форма корпусу — та сама, що в src/wreck.ts (HULL, BREACH, STERN_GAP, BULKHEADS, BOILER).
# Локальні координати гри: x — упоперек, z — від корми (−16) до носа (+16), y — угору від дна трюму.
WRECK_HULL = [(-16, 4.0), (-12, 4.8), (6, 4.8), (10, 4.2), (12, 3.5), (13.5, 2.6), (15, 1.4), (16, 0.0)]
WRECK_BREACH = (-4.0, -0.5)  # пробоїна на борту +x
WRECK_STERN_GAP = 1.6  # корма відламана: прохід |x| < 1.6
WRECK_BULKHEADS = [(-7.0, 1.2, 3.6), (5.0, -3.6, -1.2)]  # z перегородки, двері від x0 до x1
WRECK_BOILER = (-2.2, -11.0, 0.9)


def wreck_w(z):
    for (z0, w0), (z1, w1) in zip(WRECK_HULL, WRECK_HULL[1:]):
        if z <= z1:
            return lerp(w0, w1, (z - z0) / (z1 - z0))
    return 0.0


def wreck_top(z):
    return 2.6 + 1.4 * smooth(7, 16, z)


def build_wreck():
    r = root("wreck")
    rr = random.Random(101)
    G = lambda x, y, z: (x, -z, y)  # гра → Blender
    red, white = M(0x7a2f26, 0.8), M(0xcfcabb, 0.7)
    paint = [M(0x2f3a40, 0.7), M(0x2f3a40, 0.7), M(0x8a4a2a, 0.9), M(0x6e3a22, 0.9), M(0xa35a30, 0.9)]
    algae = [M(0x55663a, 0.9), M(0x667a42, 0.9)]
    rust = [M(0x8a4a2a, 0.9), M(0x6e3a22, 0.9), M(0xa35a30, 0.9)]
    n = [0]

    def plate(a, b, y0, y1, col, t=0.22):
        (ax, az), (bx, bz) = a, b
        dx, dy = bx - ax, -(bz - az)
        n[0] += 1
        box(math.hypot(dx, dy) + 0.02, t, y1 - y0).rot("Z", math.atan2(dy, dx)) \
            .move((ax + bx) / 2, -(az + bz) / 2, (y0 + y1) / 2).color(col).obj(f"wreck_p{n[0]}", r)

    def panel(a, b, top):
        """Ділянка борту: червоне днище, біла смуга, фарба або іржа, водорості по краю."""
        plate(a, b, -1.2, 0.45, red)
        plate(a, b, 0.45, 0.6, white)
        plate(a, b, 0.6, top, rr.choice(paint))
        plate(a, b, top, top + 0.07, rr.choice(algae), 0.28)

    # Борти
    for s in (-1, 1):
        for (z0, w0), (z1, w1) in zip(WRECK_HULL, WRECK_HULL[1:]):
            k = max(1, math.ceil(math.hypot(z1 - z0, w1 - w0) / 1.3))
            for i in range(k):
                za, zb = lerp(z0, z1, i / k), lerp(z0, z1, (i + 1) / k)
                wa, wb = lerp(w0, w1, i / k), lerp(w0, w1, (i + 1) / k)
                zm = (za + zb) / 2
                if s > 0 and WRECK_BREACH[0] < zm < WRECK_BREACH[1]:
                    continue
                top = wreck_top(zm)
                near = s > 0 and min(abs(zm - WRECK_BREACH[0]), abs(zm - WRECK_BREACH[1])) < 1.5
                if near or rr.random() < 0.12:
                    top -= rr.uniform(0.4, 1.2)
                panel((s * wa, za), (s * wb, zb), top)
    # Рвані краї пробоїни
    for zz, lean in ((WRECK_BREACH[0], -1), (WRECK_BREACH[1], 1)):
        for j in range(3):
            y = 0.2 + j * 0.7
            poly([(0, 0), (lean * 0.55, 0.3), (lean * 0.1, 0.65)], "yz", 0, 0.05).rot("Z", rr.uniform(-0.5, 0.5)) \
                .move(*G(4.85, y, zz)).color(rr.choice(rust)).obj("wreck_shard", r)
    # Корма відламана: лишились краї транця
    for s in (-1, 1):
        for x0, x1 in ((4.0, 2.8), (2.8, WRECK_STERN_GAP)):
            panel((s * x0, -16), (s * x1, -16), 2.6 - rr.uniform(0.2, 1.3))
    # Перегородки з дверима
    for zb, d0, d1 in WRECK_BULKHEADS:
        w = wreck_w(zb) - 0.1
        for xa, xb in ((-w, d0), (d1, w)):
            k = max(1, math.ceil((xb - xa) / 1.3))
            for i in range(k):
                plate((lerp(xa, xb, i / k), zb), (lerp(xa, xb, (i + 1) / k), zb), -1.2, 2.2 - rr.uniform(0, 0.5), rr.choice(rust), 0.18)
        for x in (d0, d1):
            limb(G(x, -0.5, zb), G(x, 2.0, zb), 0.07, 0.07, 6).color(rust[1]).obj("wreck_door", r, True)
    # Шпангоути зсередини
    zz = -15.0
    while zz < 14:
        if not (WRECK_BREACH[0] - 0.5 < zz < WRECK_BREACH[1] + 0.5):
            for s in (-1, 1):
                w = wreck_w(zz) - 0.2
                box(0.14, 0.14, wreck_top(zz) + 0.5).move(*G(s * w, (wreck_top(zz) - 0.5) / 2 - 0.1, zz)).color(rust[0]).obj("wreck_rib", r)
        zz += 2.0
    # Бімси палуби: частина обламана
    for zz, part in ((-13, 1), (-9, 0.5), (-2.5, 1), (2, -0.6), (8.5, 0.7)):
        w = wreck_w(zz) - 0.1
        x0, x1 = (-w, -w + 2 * w * part) if part > 0 else (w + 2 * w * part, w)
        y = wreck_top(zz) - 0.12
        box(x1 - x0, 0.18, 0.18).move(*G((x0 + x1) / 2, y, zz)).color(rr.choice(rust)).obj("wreck_beam", r)
    # Ілюмінатори зовні
    zz = -13.5
    while zz < 4.5:
        for s in (-1, 1):
            if s > 0 and WRECK_BREACH[0] - 0.6 < zz < WRECK_BREACH[1] + 0.6:
                continue
            x = s * (wreck_w(zz) + 0.12)
            torus(0.17, 0.035, 14, 5).rot("Y", math.pi / 2).move(*G(x, 1.6, zz)).color(M(0xb08a3a, 0.4, 0.6)).obj("wreck_port", r)
            cyl(10, 0.15, depth=0.04).rot("Y", math.pi / 2).move(*G(x, 1.6, zz)).color(M(0x1d3a40, 0.2)).obj("wreck_glass", r)
        zz += 2.5
    # Форштевень, клюзи, якірний ланцюг на піску
    limb(G(0, -1.2, 16.05), G(0, 4.3, 16.05), 0.16, 0.13, 8).color(paint[0]).obj("wreck_stem", r, True)
    for s in (-1, 1):
        torus(0.2, 0.06, 12, 5).rot("Y", math.pi / 2).rot("Z", -s * 0.5).move(*G(s * 2.15, 3.2, 14.2)).color(rust[1]).obj("wreck_hawse", r)
    chain = [G(2.3, 3.1, 14.2), G(3.2, 1.8, 15.6), G(4.4, 0.5, 17.4), G(5.6, 0.1, 19.6), G(6.4, 0.08, 22.5), G(6.2, 0.08, 25.5)]
    sweep(chain, [0.09] * len(chain), 6).color(M(0x3a2a20, 0.9)).obj("wreck_chain", r, True)
    # Зламана щогла лежить поперек трюму
    limb(G(-5.4, 2.95, -1.8), G(6.6, 2.4, 3.6), 0.17, 0.12, 10).color(M(0x6a5038, 0.9)).obj("wreck_mast", r, True)
    limb(G(1.2, 2.7, 1.2), G(0.4, 2.95, -2.6), 0.07, 0.06, 6).color(M(0x6a5038, 0.9)).obj("wreck_yard", r, True)
    # Машинне відділення: котел, штурвал на підлозі
    bx, bz, br = WRECK_BOILER
    cyl(16, br, depth=2.0).move(*G(bx, 0.9, bz)).color(lambda f: rr.choice(rust)).obj("wreck_boiler", r, True)
    sphere(16, 6, br).scale(1, 1, 0.4).move(*G(bx, 1.9, bz)).color(rust[1]).obj("wreck_boiler_top", r, True)
    limb(G(bx + 0.5, 1.6, bz), G(bx + 1.4, 1.9, bz + 2.4), 0.1, 0.1, 6).color(rust[2]).obj("wreck_pipe", r, True)
    torus(0.42, 0.04, 18, 5).move(*G(1.8, 0.08, -12.5)).color(M(0x6a5038, 0.9)).obj("wreck_wheel", r)
    for k in range(4):
        a = k * math.pi / 4
        limb(G(1.8 - math.cos(a) * 0.55, 0.08, -12.5 - math.sin(a) * 0.55), G(1.8 + math.cos(a) * 0.55, 0.08, -12.5 + math.sin(a) * 0.55),
             0.025, 0.025, 4).color(M(0x6a5038, 0.9)).obj("wreck_spoke", r)
    # Вантаж у носовому трюмі й дошки на підлозі
    for x, z, rot in ((-1.8, 7.2, 0.3), (1.6, 8.4, -0.2), (-0.6, 12.5, 0.6)):
        box(0.8, 0.8, 0.6).rot("Z", rot).move(*G(x, 0.3, z)).color(M(0x7a5a36, 0.9)).obj("wreck_crate", r)
    for i in range(6):
        x, z = rr.uniform(-3, 3), rr.uniform(-6, 4)
        box(0.25, rr.uniform(1.2, 2.4), 0.06).rot("Z", rr.uniform(0, math.pi)).move(*G(x, 0.04, z)).color(M(0x5a4632, 0.9)).obj("wreck_plank", r)
    # Рятувальне коло на борту
    torus(0.32, 0.08, 16, 6).rot("Y", math.pi / 2) \
        .color(lambda f: M(0xe8e4dc, 0.6) if int((math.atan2(center(f).y, center(f).z) + 4) * 1.27) % 2 else M(0xc8382a, 0.6)) \
        .move(*G(4.98, 1.9, 2.6)).obj("wreck_ring", r)


# ---------------------------------------------------------------- збірка

build_fish()
build_dolphin()
build_whale()
build_turtle()
build_ray()
build_sunfish()
build_crab()
build_jelly()
build_moray()
build_seahorse()
build_reef_shark()
build_manta()
build_otter()
build_seal()
build_urchin()
build_octopus()
build_starfish()
build_conger()
build_angler()
build_squid()
build_glow_jelly()
build_seapen()
build_diver()
build_bags()
build_boat()
build_trash()
build_reef_trash()
build_kelp_trash()
build_trench_trash()
build_heavy()
build_piling()
build_wreck()
build_flora()
build_props()
build_station()

roots = [o for o in scene.objects if o.parent is None]
print("MODELS:", len(roots), sorted(o.name for o in roots))
total = 0
for o in roots:
    tris = sum(len(c.data.loop_triangles) if (c.data.calc_loop_triangles() or True) else 0 for c in o.children if c.type == "MESH")
    total += tris
    print(f"  {o.name:16s} parts={len(o.children):3d} tris={tris}")
print("TOTAL TRIS:", total)

# Частини кожної моделі зливаємо в один меш: гра все одно об'єднує їх, а сотні дрібних вузлів роздувають GLB
if not PREVIEW:
    for o in roots:
        kids = [c for c in o.children if c.type == "MESH"]
        if len(kids) < 2:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for c in kids:
            c.select_set(True)
        bpy.context.view_layer.objects.active = kids[0]
        bpy.ops.object.join()

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action="SELECT")
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_apply=True)
print("EXPORTED", OUT, os.path.getsize(OUT), "bytes")

# ---------------------------------------------------------------- прев'ю-аркуш
if PREVIEW:
    os.makedirs(PREVIEW, exist_ok=True)
    only = set(argv[2].split(",")) if len(argv) > 2 else None  # одна модель або кілька через кому
    if only:
        for o in roots:
            if o.name not in only:
                for c in [o] + list(o.children):
                    c.hide_render = True
        roots = [o for o in roots if o.name in only]
    cols = 6 if not only else min(3, len(roots))
    cell = 3.0
    for i, o in enumerate(sorted(roots, key=lambda o: o.name)):
        pts = [c.matrix_world @ Vector(b) for c in o.children if c.type == "MESH" for b in c.bound_box]
        mn = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
        mx = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
        size = max((mx - mn).length, 1e-3)
        k = 2.4 / size
        ctr = (mn + mx) / 2
        o.scale = (k, k, k)
        o.location = Vector(((i % cols) * cell, -(i // cols) * cell * 0.0, -(i // cols) * cell)) - ctr * k
        o.rotation_euler = (0, 0, 0)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    coll.objects.link(cam)
    rows = math.ceil(len(roots) / cols)
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = cols * cell * 1.02
    cx, cz = (cols - 1) * cell / 2, -(rows - 1) * cell / 2
    # Вигляд спереду-збоку-зверху
    cam.location = (cx + 20, -20, cz + 14)
    direction = Vector((cx, 0, cz)) - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.color_type = "MATERIAL"
    scene.display.shading.light = "STUDIO"
    scene.render.resolution_x = 1800
    scene.render.resolution_y = int(1800 * rows / cols * 0.95) + 200
    scene.render.filepath = os.path.join(PREVIEW, "models.png")
    bpy.ops.render.render(write_still=True)
    print("PREVIEW", scene.render.filepath)

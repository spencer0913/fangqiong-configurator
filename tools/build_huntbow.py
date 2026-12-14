#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
猎弓 mod · 离线烘焙

与方穹不同，这份 3MF 自带完整装配结构（Metadata/model_settings.config 的 <assemble>），
所以不需要外部预览 GLB —— 直接按 assemble 的变换把 45 个对象摆回装配形态：

  1. 3D/3dmodel.model 里 object N 只是 <component p:path=... objectid=.../> 的引用，
     几何真正存在 p:path 指向的 object_M.model（M 与 N 无关），按路径建映射才不会错位；
  2. 装配位置取 <assemble_item offset>（3MF 的 transform 平移基准与此差一个 Z 常量）；
  3. 133.8 万面对网页偏重，按比例减面到约 35 万面（预览用，导出仍走原始 3MF）。

用法:
  python tools/build_huntbow.py                    # 正式输出 data/models/huntbow/
  python tools/build_huntbow.py --assemble rot      # 4 个带旋转的零件也应用旋转
  python tools/build_huntbow.py --out .tmp/probe --no-index
"""
import argparse
import json
import os
import re
import shutil
import sys
import zipfile
import xml.etree.ElementTree as ET

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import build as build_mod  # noqa: E402
from build import layout_explode  # noqa: E402

# 猎弓默认从正面看，爆炸布局也按这个视平面算，否则换视角看会互相穿插
EXPLODE_VIEW = (0.02, 0.05, 1.0)

SRC_3MF = r"C:\Users\mli\Desktop\猎弓mod.3mf"
FANGQIONG_JSON = os.path.join(ROOT, "data", "models", "fangqiong", "model.json")

C = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
P = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"

REDUCTION = 0.72          # 减面比例（面数降到 28%）
MIN_TRIS_KEEP = 900       # 低于这个面数的零件不再减面，避免小件崩形
MODEL_ID = "huntbow"

# 四套配色都以原厂 extruder 分区为骨架：只换颜色，不改哪些零件同色
PRESETS = [
    ("原厂五色", {1: "#000000", 2: "#8000ff", 3: "#00ff40", 4: "#ff8000", 5: "#ff8000"}),
    ("黑金战术", {1: "#1c1c1c", 2: "#ffc800", 3: "#3a3a3a", 4: "#ffc800", 5: "#b8b8b8"}),
    ("赤烬",     {1: "#1c1c1c", 2: "#c0392b", 3: "#8c1f28", 4: "#e8e0d0", 5: "#9a9897"}),
    ("极地蓝",   {1: "#dfe9f2", 2: "#2b4a6f", 3: "#7fb3d5", 4: "#ffcf66", 5: "#b8b8b8"}),
]

VR = re.compile(rb'<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"')
TR = re.compile(rb'<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"')


def read_mesh(z, path):
    raw = z.read(path)
    v = np.array(VR.findall(raw), dtype=np.float32)
    f = np.array(TR.findall(raw), dtype=np.int64)
    return v, f


def mesh_area(pos, idx):
    tri = pos[idx.reshape(-1, 3).astype(np.int64)]
    cross = np.cross(tri[1] - tri[0], tri[2] - tri[0])
    return float(np.linalg.norm(cross, axis=1).sum() * 0.5)


def clean_name(name):
    base = re.sub(r"\.stl_(\d+)$", r" \1", name)
    base = base.replace("猎弓mod", "猎弓")
    return base.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--assemble", choices=["offset", "rot"], default="offset",
                    help="offset 只平移；rot 再叠加 assemble transform 里的旋转")
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "models", MODEL_ID))
    ap.add_argument("--no-index", action="store_true")
    args = ap.parse_args()

    import fast_simplification

    z = zipfile.ZipFile(SRC_3MF)
    root = ET.fromstring(z.read("3D/3dmodel.model"))

    # object id -> (几何文件, 文件内 object id)
    ref = {}
    for o in root.iter(C + "object"):
        comp = o.find(C + "components/" + C + "component")
        if comp is not None:
            ref[int(o.get("id"))] = (comp.get(P + "path").lstrip("/"), int(comp.get("objectid")))

    ms = ET.fromstring(z.read("Metadata/model_settings.config"))
    info = {}
    for o in ms.findall("object"):
        md = {m.get("key"): m.get("value") for m in o.findall("metadata")}
        info[int(o.get("id"))] = {
            "name": md.get("name", ""),
            "extruder": int(md.get("extruder", "1")),
        }

    asm = {}
    for a in ms.find("assemble").findall("assemble_item"):
        t = np.array([float(x) for x in a.get("transform").split()])
        off = a.get("offset")
        asm[int(a.get("object_id"))] = (
            t[:9].reshape(3, 3),
            t[9:12],
            np.array([float(x) for x in off.split()]) if off else None,
        )

    cfg = json.loads(z.read("Metadata/project_settings.config").decode("utf-8"))
    filament = cfg.get("filament_colour", [])
    plates = ms.findall("plate")

    # ---- 取几何 + 装配 ----
    staged, missing = [], []
    for oid, (path, inner) in sorted(ref.items()):
        if oid not in asm:
            missing.append(oid)
            continue
        v, f = read_mesh(z, path)
        if len(v) == 0 or len(f) == 0:
            missing.append(oid)
            continue
        R, T, off = asm[oid]
        if off is None:
            off = T
        pos = v @ R + off if args.assemble == "rot" else v + off

        tris = len(f)
        if tris > MIN_TRIS_KEEP:
            pos, f2 = fast_simplification.simplify(pos, f.astype(np.int32), target_reduction=REDUCTION)
            f = f2.astype(np.int64)
        staged.append({"objectId": oid, "pos": pos.astype(np.float32), "faces": f, **info.get(oid, {})})

    if missing:
        print("  !! 跳过无几何的对象:", missing)

    allpts = np.vstack([s["pos"] for s in staged])
    gmin, gmax = allpts.min(0), allpts.max(0)
    center = (gmin + gmax) / 2.0
    span = float((gmax - gmin).max())

    # 每件以整机中心为原点，算包围盒/质心/表面积
    for s in staged:
        s["local"] = (s["pos"] - center).astype(np.float32)
        mn, mx = s["local"].min(0), s["local"].max(0)
        s["mn"], s["mx"] = mn, mx
        s["centroid"] = (mn + mx) / 2.0
        s["extent"] = mx - mn
        s["area"] = mesh_area(s["local"], s["faces"])
        del s["pos"]

    # 按装配顺序编号（沿 Y 轴从下到上），让清单顺序跟实物走向一致
    staged.sort(key=lambda s: (s["centroid"][1], s["objectId"]))
    for i, s in enumerate(staged, 1):
        s["id"] = i

    build_mod.EXPLODE_VIEW = EXPLODE_VIEW
    offsets, box = layout_explode(staged, span)

    os.makedirs(args.out, exist_ok=True)
    chunks, parts = [], []
    cursor = 0
    for s in staged:
        pos = s["local"].astype(np.float32)
        idx = s["faces"].reshape(-1).astype(np.uint32)
        chunks.append(pos.tobytes())
        chunks.append(idx.tobytes())
        parts.append({
            "id": s["id"],
            "name": clean_name(s["name"]) or ("零件 %d" % s["id"]),
            "file": s["name"],
            "objectId": int(s["objectId"]),
            "extruder": int(s["extruder"]),
            "offset": cursor,
            "verts": int(len(pos)),
            "tris": int(len(idx) // 3),
            "bbox": [round(float(x), 2) for x in np.concatenate([s["mn"], s["mx"]])],
            "centroid": [round(float(x), 2) for x in s["centroid"]],
            "explode": [round(float(x), 2) for x in offsets[staged.index(s)]],
            "area": round(s["area"], 2),
        })
        cursor += pos.nbytes + idx.nbytes

    with open(os.path.join(args.out, "meshes.bin"), "wb") as fh:
        fh.write(b"".join(chunks))
    shutil.copyfile(SRC_3MF, os.path.join(args.out, "source.3mf"))

    base_palette = json.load(open(FANGQIONG_JSON, encoding="utf-8"))["palette"]

    # 原工程的耗材色大多不在 24 色卡里，补进去：色卡、筛选、拆分文件名才有正经颜色名
    filament_names = {"#000000": "原厂黑", "#8000ff": "原厂紫",
                      "#00ff40": "原厂绿", "#ff8000": "原厂橙"}
    palette = list(base_palette)
    for h in dict.fromkeys(str(x).lower() for x in filament):
        if h and not any(str(p["hex"]).lower() == h for p in palette):
            palette.append({"name": filament_names.get(h, "原厂色"), "hex": h})
    if len(palette) != len(base_palette):
        print("  色卡补充 %d 个原厂色" % (len(palette) - len(base_palette)))

    presets = []
    for name, mapping in PRESETS:
        presets.append({
            "id": "hb-" + str(PRESETS.index((name, mapping)) + 1),
            "name": name,
            "colors": {str(p["id"]): mapping.get(int(p["extruder"]), "#b8b8b8") for p in parts},
        })

    model = {
        "id": MODEL_ID,
        "name": "猎弓 mod",
        "en": "HUNTBOW",
        "partCount": len(parts),
        "notice": "45 装配件 · 装配结构取自 3MF 自带 assemble",
        "description": "拓竹工程自带装配关系的一支猎弓：45 件按原装配位置摆放，可直接逐件改色。",
        "center": [round(float(v), 2) for v in center],
        "size": [round(float(v), 2) for v in (gmax - gmin)],
        "explodeBox": box,
        "view": list(EXPLODE_VIEW),
        "defaultView": "front",
        "source3mf": "data/models/%s/source.3mf" % MODEL_ID,
        "binary": "data/models/%s/meshes.bin" % MODEL_ID,
        "filament": filament,
        "plates": len(plates),
        "buildDate": "2026-12-14",
    }
    out = {"model": model, "palette": palette, "presets": presets,
           "parts": parts, "display": []}
    with open(os.path.join(args.out, "model.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))

    print("  零件 %d，三角面 %d，meshes.bin %.1f MB，装配=%s" % (
        len(parts), sum(p["tris"] for p in parts), cursor / 1e6, args.assemble))
    print("  尺寸 %s，盘数 %d，耗材色 %s" % (np.round(gmax - gmin, 1), len(plates), filament))

    if not args.no_index:
        build_index()


def build_index():
    models = []
    base = os.path.join(ROOT, "data", "models")
    for mid in sorted(os.listdir(base)):
        mj = os.path.join(base, mid, "model.json")
        if not os.path.exists(mj):
            continue
        m = json.load(open(mj, encoding="utf-8"))["model"]
        models.append({
            "id": m["id"],
            "name": m["name"],
            "partCount": m["partCount"],
            "notice": m["notice"],
            "description": m["description"],
            "size": m["size"],
            "color": m.get("accent", "#ffcf66"),
        })
    # 方穹排第一位（默认模型）
    models.sort(key=lambda m: (m["id"] != "fangqiong", m["id"]))
    with open(os.path.join(ROOT, "data", "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"models": models}, fh, ensure_ascii=False, indent=1)
    print("  data/index.json: %s" % ", ".join(m["id"] for m in models))


if __name__ == "__main__":
    main()

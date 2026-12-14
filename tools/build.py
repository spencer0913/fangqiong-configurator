#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
方穹 · 零件配色器 —— 离线构建脚本

把 3MF 工程 + 装配预览 GLB + 站点配色配置，烘焙成本地项目使用的数据：

  data/model.json   零件、色卡、预设、3MF 对象映射
  data/meshes.bin   每个零件的 positions(float32) + indices(uint32)
  data/source.3mf   原始打印工程（导出时在浏览器里改写配色，几何不动）

用法:
  python tools/build.py
"""
import io
import json
import os
import re
import shutil
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile

# 爆炸布局：把零件投影到初始视角的平面上散开，再按包围盒互相推开
# EXPLODE_VIEW 与前端 VIEWS.iso 保持一致，保证默认视角看过去是「完全散开」的图
EXPLODE_VIEW = (0.62, 0.34, 1.0)
EXPLODE_SPREAD = 2.0      # 投影平面内的初试放大倍数
EXPLODE_GAP = 0.024       # 零件之间的间隙（占整机跨度的比例）
EXPLODE_PADDING = 1.12    # 包围盒外扩，避免贴边

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(DATA, "models", "fangqiong")   # 多模型：每个模型一个目录
SRC_3MF = r"C:\Users\mli\Desktop\樱花冰蓝.3mf"
GLB = os.path.join(ROOT, "tools", "source", "fangqiong-preview.glb")
CFG = os.path.join(ROOT, "tools", "source", "fangqiong-config.json")

C = "{http://schemas.microsoft.com/3dmanufacturing/core/2015/02}"
P = "{http://schemas.microsoft.com/3dmanufacturing/production/2015/06}"

# ---------------------------------------------------------------- 3MF 索引
def index_3mf():
    """读取 3MF 的零件名 -> 对象 id 映射（导出配色时要按对象 id 改 extruder）。"""
    z = zipfile.ZipFile(SRC_3MF)
    root = ET.fromstring(z.read("Metadata/model_settings.config"))
    objs = {}
    for o in root.findall("object"):
        md = {m.get("key"): m.get("value") for m in o.findall("metadata")}
        name = md.get("name", "")
        m = re.search(r"零件\s*(\d+)", name)
        pid = int(m.group(1)) if m else None
        part = o.find("part")
        pmd = {m2.get("key"): m2.get("value") for m2 in part.findall("metadata")} if part is not None else {}
        objs[o.get("id")] = {
            "partNo": pid,
            "name": name,
            "extruder": int(md.get("extruder", "1")),
            "partName": pmd.get("name", ""),
        }
    fil = json.loads(z.read("Metadata/project_settings.config").decode("utf-8"))
    return objs, fil


def match_object(objs, part_no, source_name):
    """优先用 零件NN 匹配，退回文件名匹配。"""
    for oid, info in objs.items():
        if info["partNo"] == part_no:
            return oid
    base = os.path.splitext(source_name)[0].lower()
    cands = [oid for oid, i in objs.items()
             if os.path.splitext(i["partName"])[0].lower() == base]
    if len(cands) == 1:
        return cands[0]
    return None


# ---------------------------------------------------------------- GLB 解码
def read_glb(path):
    raw = open(path, "rb").read()
    magic, ver, length = struct.unpack("<III", raw[:12])
    assert magic == 0x46546C67, "不是 GLB"
    off, js, binary = 12, None, None
    while off < length:
        clen, ctype = struct.unpack("<II", raw[off:off + 8])
        chunk = raw[off + 8:off + 8 + clen]
        off += 8 + clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk)
        elif ctype == 0x004E4942:
            binary = chunk
    return js, binary


def decode_mesh(js, binary, mesh_index, DracoPy):
    prim = js["meshes"][mesh_index]["primitives"][0]
    ext = prim["extensions"]["KHR_draco_mesh_compression"]
    bv = js["bufferViews"][ext["bufferView"]]
    start = bv.get("byteOffset", 0)
    mesh = DracoPy.decode(binary[start:start + bv["byteLength"]])
    pts = np.asarray(mesh.points, dtype=np.float32)
    faces = np.asarray(mesh.faces, dtype=np.uint32)
    return pts, faces


def layout_explode(parts, span):
    """爆炸布局：仿参考站，把零件投影到初始视角的平面上铺开，
    再按投影后的矩形互相推挤，直到彼此都不重叠。

    parts: [{"id", "centroid", "extent"}]，坐标已相对整机中心。
    返回 [(dx, dy, dz)] 与 (中心, 尺寸) 组成的爆炸包围盒。
    """
    view = np.array(EXPLODE_VIEW, dtype=np.float64)
    view /= np.linalg.norm(view)
    right = np.cross(np.array([0.0, 1.0, 0.0]), view)
    right /= np.linalg.norm(right)
    up = np.cross(view, right)
    up /= np.linalg.norm(up)

    gap = span * EXPLODE_GAP
    items = []
    for p in parts:
        half = np.array(p["extent"], dtype=np.float64) / 2.0
        hw = hh = 0.0
        for sx in (-1.0, 1.0):
            for sy in (-1.0, 1.0):
                for sz in (-1.0, 1.0):
                    corner = np.array([sx * half[0], sy * half[1], sz * half[2]])
                    hw = max(hw, abs(corner @ right))
                    hh = max(hh, abs(corner @ up))
        center = np.array(p["centroid"], dtype=np.float64)
        # 黄金角错位：质心重合的零件也拿到不同起点，不会一直叠着
        phase = p["id"] * 2.399963
        items.append({
            "id": p["id"],
            "center": center,
            "hw": hw * EXPLODE_PADDING,
            "hh": hh * EXPLODE_PADDING,
            "x": float(center @ right) * EXPLODE_SPREAD + np.cos(phase) * gap,
            "y": float(center @ up) * EXPLODE_SPREAD + np.sin(phase) * gap,
        })

    # 两两推挤：沿重叠更少的那个轴分开，直到没有重叠
    for _ in range(1000):
        moved = 0
        for i in range(len(items)):
            a = items[i]
            for j in range(i + 1, len(items)):
                b = items[j]
                dx = b["x"] - a["x"]
                dy = b["y"] - a["y"]
                ox = a["hw"] + b["hw"] + gap - abs(dx)
                oy = a["hh"] + b["hh"] + gap - abs(dy)
                if ox <= 0 or oy <= 0:
                    continue
                moved += 1
                if ox < oy:
                    step = (ox + gap * 0.02) * 0.5 * (1 if dx >= 0 else -1)
                    a["x"] -= step
                    b["x"] += step
                else:
                    step = (oy + gap * 0.02) * 0.5 * (1 if dy >= 0 else -1)
                    a["y"] -= step
                    b["y"] += step
        if not moved:
            break

    min_x = min(it["x"] - it["hw"] for it in items)
    max_x = max(it["x"] + it["hw"] for it in items)
    min_y = min(it["y"] - it["hh"] for it in items)
    max_y = max(it["y"] + it["hh"] for it in items)
    mid_x, mid_y = (min_x + max_x) / 2.0, (min_y + max_y) / 2.0

    offsets = []
    for it in items:
        target = right * (it["x"] - mid_x) + up * (it["y"] - mid_y)
        offsets.append(target - it["center"])

    # 爆炸后的整体包围盒（含包围盒外扩），前端用来精确取景
    lo = np.full(3, np.inf)
    hi = np.full(3, -np.inf)
    for it, off in zip(items, offsets):
        half = np.array(next(p["extent"] for p in parts if p["id"] == it["id"])) / 2.0
        c = it["center"] + off
        lo = np.minimum(lo, c - half)
        hi = np.maximum(hi, c + half)
    box = {"center": [round(float(v), 2) for v in (lo + hi) / 2.0],
           "size": [round(float(v), 2) for v in (hi - lo)]}
    return offsets, box


def node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T  # column-major
    m = np.eye(4)
    if "rotation" in node:
        x, y, z, w = node["rotation"]
        m[:3, :3] = np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ])
    if "scale" in node:
        m[:3, :3] = m[:3, :3] @ np.diag(node["scale"])
    if "translation" in node:
        m[:3, 3] = node["translation"]
    return m


def main():
    if not os.path.exists(GLB):
        sys.exit("缺少装配预览 GLB: %s" % GLB)
    import DracoPy

    os.makedirs(OUT, exist_ok=True)
    cfg = json.load(open(CFG, encoding="utf-8"))
    objs, filament = index_3mf()
    original_colors = filament["filament_colour"]

    js, binary = read_glb(GLB)
    nodes = js["nodes"]

    # 场景里 47 个可配色零件 + 1 个展示银管
    parts, display = [], []
    for node in nodes:
        extras = node.get("extras", {})
        if node.get("mesh") is None:
            continue
        pts, faces = decode_mesh(js, binary, node["mesh"], DracoPy)
        if extras.get("display_only"):
            display.append((node.get("name", "display"), pts, faces))
        else:
            parts.append((extras.get("part_id"), node.get("name", ""), pts, faces))

    parts.sort(key=lambda x: x[0])

    # 全局中心（让旋转围绕模型中心）
    allpts = np.vstack([p[2] for p in parts] + [d[1] for d in display])
    gmin, gmax = allpts.min(0), allpts.max(0)
    center = (gmin + gmax) / 2.0
    span = float((gmax - gmin).max())

    meta = {p["id"]: p for p in cfg["parts"]}
    chunks, part_meta = [], []
    cursor = 0

    # 先把每个零件的本地几何 / 包围盒算出来，再统一排爆炸布局
    staged = []
    for pid, node_name, pts, faces in parts:
        info = meta.get(pid, {})
        source_name = info.get("sourceName", node_name)
        oid = match_object(objs, pid, source_name)
        if oid is None:
            print("  !! 未能匹配 3MF 对象: part", pid, source_name)

        local = pts - center
        mn, mx = local.min(0), local.max(0)
        centroid = (mn + mx) / 2.0
        staged.append({
            "id": pid, "node_name": node_name, "info": info, "source_name": source_name,
            "oid": oid, "local": local, "faces": faces, "mn": mn, "mx": mx,
            "centroid": centroid, "extent": mx - mn,
        })

    explode_offsets, explode_box = layout_explode(staged, span)

    for item, explode in zip(staged, explode_offsets):
        pid, oid = item["id"], item["oid"]
        pos = item["local"].astype(np.float32)
        idx = item["faces"].reshape(-1).astype(np.uint32)
        chunks.append(pos.tobytes())
        chunks.append(idx.tobytes())
        part_meta.append({
            "id": pid,
            "name": item["info"].get("displayName", item["node_name"]),
            "file": item["source_name"],
            "objectId": int(oid) if oid else None,
            "extruder": objs[oid]["extruder"] if oid else 1,
            "offset": cursor,
            "verts": int(len(pos)),
            "tris": int(len(idx) // 3),
            "bbox": [round(float(v), 2) for v in np.concatenate([item["mn"], item["mx"]])],
            "centroid": [round(float(v), 2) for v in item["centroid"]],
            "explode": [round(float(v), 2) for v in explode],
        })
        cursor += pos.nbytes + idx.nbytes
        if oid is None:
            print("  匹配失败:", pid, item["source_name"])

    display_meta = []
    for name, pts, faces in display:
        local = pts - center
        pos = local.astype(np.float32)
        idx = faces.reshape(-1).astype(np.uint32)
        chunks.append(pos.tobytes())
        chunks.append(idx.tobytes())
        display_meta.append({
            "name": "外露银管",
            "offset": cursor,
            "verts": int(len(pos)),
            "tris": int(len(idx) // 3),
        })
        cursor += pos.nbytes + idx.nbytes

    with open(os.path.join(OUT, "meshes.bin"), "wb") as fh:
        fh.write(b"".join(chunks))

    shutil.copyfile(SRC_3MF, os.path.join(OUT, "source.3mf"))
    shutil.copyfile(CFG, os.path.join(DATA, "model-config.json"))

    # 默认配色 = 原工程 extruder 对应的耗材颜色，逐件核对是否与预设一致
    sakura = cfg["presets"][0]["colors"]
    agree = 0
    for p in part_meta:
        raw = original_colors[p["extruder"] - 1].lower()
        if sakura.get(str(p["id"]), "").lower() == raw:
            agree += 1
    print("  原工程耗材色与「%s」预设一致: %d/%d" % (cfg["presets"][0]["name"], agree, len(part_meta)))

    model = {
        "id": cfg["model"]["id"],
        "name": cfg["model"]["name"],
        "partCount": len(part_meta),
        "notice": cfg["model"]["notice"],
        "description": cfg["model"]["description"],
        "center": [round(float(v), 2) for v in center],
        "size": [round(float(v), 2) for v in (gmax - gmin)],
        "explodeBox": explode_box,
        "view": list(EXPLODE_VIEW),
        "source3mf": "data/models/fangqiong/source.3mf",
        "binary": "data/models/fangqiong/meshes.bin",
        "filament": original_colors,
        "buildDate": "2026-12-09",
    }

    out = {
        "model": model,
        "palette": [{"name": n, "hex": h} for n, h in cfg["palette"]],
        "presets": cfg["presets"],
        "parts": part_meta,
        "display": display_meta,
    }
    with open(os.path.join(OUT, "model.json"), "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print("  零件 %d，展示件 %d，三角面 %d" % (
        len(part_meta), len(display_meta), sum(p["tris"] for p in part_meta)))
    print("  meshes.bin %.1f MB" % (cursor / 1e6))


if __name__ == "__main__":
    main()

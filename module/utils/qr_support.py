# coding=UTF-8
"""纯本地 SVG 二维码生成工具（零 Pillow 依赖，零 import 副作用）。"""
from __future__ import annotations

import base64
import io


def generate_qr_svg_data_url(text: str, *, box_size: int = 8, border: int = 2) -> str:
    """生成可直接用于 `<img src="...">` 的 SVG Data URL 二维码。"""
    value = str(text or "").strip()
    if not value:
        return ""
    import qrcode
    import qrcode.image.svg

    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=box_size,
        border=border,
        image_factory=qrcode.image.svg.SvgPathImage,
    )
    qr.add_data(value)
    qr.make(fit=True)
    img = qr.make_image()
    buffer = io.BytesIO()
    img.save(buffer)
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{encoded}"

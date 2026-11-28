# 拼每版 4 页总览：顶部标题条 + 色阶；每张截图上方独立说明条，不压内容
from PIL import Image, ImageDraw, ImageFont
import json
d = '/workspace/jianli-demo-shots/'
B = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'; R = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
ft = ImageFont.truetype(B, 30, index=2); fsub = ImageFont.truetype(R, 18, index=2); fcap = ImageFont.truetype(B, 18, index=2); fsm = ImageFont.truetype(R, 15, index=2)
pal = json.load(open('/workspace/jianli-demo/scripts/palettes.json'))
titles = {'A': ('A · 稳重政企蓝', '深色侧栏 · 高密度 · 参照 Linear / shadcn dashboard'),
          'B': ('B · 浅色简洁', '白底留白 · 卡片式 · 参照 Vercel / Stripe'),
          'C': ('C · 工地橙 / 石板灰 · 侧边栏版（老板选定）', '可折叠侧边栏 · ⌘K · 动效统一 150–300ms ease-out · 尊重减少动态效果')}
pages = [('登录', '登录页'), ('首页', '公司级首页 · 项目监理总览'), ('项目管理', '公司级 · 项目管理列表'), ('每日记录', '项目级 · 每日记录 + 添加记录弹窗')]
import sys
for t in (sys.argv[1] if len(sys.argv) > 1 else 'ABC'):
    W, H, pad, cap, top = 960, 600, 32, 44, 112
    im = Image.new('RGB', (W * 2 + pad * 3, top + (cap + H) * 2 + pad * 3), '#f4f5f7'); dr = ImageDraw.Draw(im)
    dr.rectangle([0, 0, im.width, top], fill='#ffffff'); dr.line([0, top, im.width, top], fill='#e4e7ec')
    dr.text((pad, 26), titles[t][0], font=ft, fill='#111827'); dr.text((pad, 70), titles[t][1], font=fsub, fill='#6b7280')
    sc = pal[t]['primary']; steps = ['50','100','200','300','400','500','600','700','800','900','950']
    x0 = im.width - pad - len(steps) * 40
    for i, k in enumerate(steps):
        dr.rounded_rectangle([x0 + i * 40, 28, x0 + i * 40 + 34, 62], 6, fill=sc[k], outline='#e5e7eb' if i < 2 else None)
        dr.text((x0 + i * 40 + 17, 70), k, font=fsm, fill='#9ca3af', anchor='mt')
    dr.text((x0 - 16, 45), f'主色 {sc["600"]}', font=fsub, fill='#374151', anchor='rm')
    for i, (n, c) in enumerate(pages):
        x = pad + (i % 2) * (W + pad); y = top + pad + (i // 2) * (H + cap + pad)
        dr.rounded_rectangle([x - 1, y - 1, x + W, y + cap + H], 10, fill='#ffffff', outline='#dfe3e8')
        dr.text((x + 16, y + cap // 2), c, font=fcap, fill='#111827', anchor='lm')
        dr.text((x + W - 16, y + cap // 2), f'{t}-{n}.png · 1440×900', font=fsm, fill='#9ca3af', anchor='rm')
        s = Image.open(f'{d}{t}-{n}.png').convert('RGB').resize((W, H), Image.LANCZOS)
        im.paste(s, (x, y + cap)); dr.line([x, y + cap, x + W, y + cap], fill='#e5e7eb')
    im.save(f'{d}{t}-总览.png', optimize=True)

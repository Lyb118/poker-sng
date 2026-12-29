# poker-sng

6-9 人朋友局德州扑克 SNG 计时器、规则速查与双模式结算工具。纯静态网页，零外部依赖、零外部图片，可离线运行。

## 功能

- **计时控场**：防漂移倒计时、15 级升盲表（12 分钟/级，L13-L15 为 10 分钟/级）、2 个休息段与换码安排、全程无前注。
- **强升盲提醒**：最后 60 秒琥珀黄、最后 10 秒珊瑚红闪烁、最后 5 秒 Web Audio 滴答、升盲瞬间全屏横幅 + 双响钟声 + 可开关中文语音播报（speechSynthesis）+ 试听按钮。
- **重买门禁**：仅 L1-L4（进入休息 1 前）筹码归零可重买，默认每人最多 2 次（上限 3 手、封顶 300 元），无 Add-on；休息 1 开始自动锁死。
- **双模式结算**：
  - 模式 A · 打完冠亚军：免数筹码，冠军 50% / 亚军 20% / 聚餐基金 30%，自动算净盈亏与统一经局主的微信收付账单，局主净留款精确等于 30% 聚餐基金。
  - 模式 B · 提前收摊：填入存活玩家剩余筹码，强校验总筹码守恒，锁定 30% 聚餐基金后剩余 70% 支持 Chip Chop / ICM 一键切换，同样一键复制微信账单。
- **规则速查**：4 色发码图例、高亮当前级升盲表、5 条线下防扯皮规则、纯 SVG/CSS 10 级德州牌型图谱。
- **安全**：所有用户输入写入 DOM 前转义，严防 XSS。

## 目录结构

```
index.html              主页面
css/style.css           黑金墨绿专业牌桌风样式（>=1024px 一屏控场 / <768px 底部 4 Tab）
js/config.js            规则常量（盲注表 / 发码 / 牌型 / 防扯皮规则）
js/settlement.js        纯结算与 ICM 计算（金额按分计算）
js/timer.js             防漂移倒计时器
js/audio.js             Web Audio 提示音 + 中文语音播报
js/store.js             状态仓库 + localStorage 持久化 + 快照 Undo
js/app.js               DOM 控场入口
manifest.webmanifest    PWA 清单
icon.svg                应用图标
sw.js                   服务工作者（预缓存全部静态资源）
scripts/build-offline.mjs   零依赖生成单文件 poker-sng-offline.html
tests/smoke.test.mjs         Node 自动化冒烟测试
```

## 使用

本地起个静态服务器（服务工作者需要 HTTP）：

```sh
npx serve .          # 或 python -m http.server 8000
# 打开 http://localhost:8000
```

## 构建与自测

```sh
node scripts/build-offline.mjs   # 生成根目录 poker-sng-offline.html 离线单文件
node tests/smoke.test.mjs        # 跑通冒烟测试
```

冒烟测试校验：无前注 15 级升盲表、6/8/9 人标准结算总账守恒、提前收摊 Chip Chop & ICM 守恒及筹码误差校验、重买门禁与 Undo、sw.js 预缓存文件全部真实存在且本地 HTTP 200 OK。

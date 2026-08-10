# 奶蛙相机

一个手机优先的实时 3D 角色相机原型。浏览器会在本地识别人的身体和面部，把画面中的人实时变成大肚子、细腿、绿眼眶的奶蛙角色。

## 现在能做什么

- 半身入镜即可识别，并自动补全画面外的肚子和腿。
- MediaPipe Pose Landmarker 的 33 个身体关键点通过两段式 IK 驱动角色骨骼。
- MediaPipe Hand Landmarker 为双手各提供 21 个关键点，驱动手腕、手指卷曲与捏合动作。
- MediaPipe Face Landmarker 驱动眨眼、张嘴和左右微笑表情。
- One Euro 动态滤波、置信度权重和关节限位共同减少抖动与反折。
- 识别默认运行在独立 Web Worker 中，Three.js 渲染线程不会被三套模型同步推理阻塞；不支持 Worker 的浏览器会自动降级。
- 手臂、腿和身体使用真实 3D 深度，能表现手在肚子前后移动的遮挡关系。
- 支持摄像头实时预览、照片上传、前后摄像头切换和成片保存。
- 识别与渲染全部在浏览器本地完成，不上传用户图像。

## 本地运行

```bash
npm install
npm run dev
```

手机摄像头需要 HTTPS 或 `localhost`。GitHub Pages 公网版本使用 HTTPS，可直接申请摄像头权限。

## 3D 角色资源

- 运行时模型：`public/assets/naiwa-rig.glb`
- 模型生成脚本：`scripts/generate-avatar.mjs`
- 结构验证脚本：`scripts/validate-avatar.mjs`

重新生成并验证模型：

```bash
npm run generate:avatar
npm run validate:avatar
npm run build
```

当前 GLB 包含蒙皮网格、21 根骨骼（含手掌、拇指与手指骨骼）、身体遮挡代理，以及 `eyeBlinkLeft`、`eyeBlinkRight`、`jawOpen`、`mouthSmileLeft`、`mouthSmileRight`、`bellyPuff` 六个形变通道。

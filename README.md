# 钰洛禾商城

微信小程序（ylh-mall）+ H5（ylh-h5）+ 项目文档（私有仓库）。

## 目录
- ylh-mall/：微信小程序源码（pages / components / utils / cloudfunctions）
- ylh-h5/：H5 商城静态站点
- 根目录 *.md / *.txt：需求、测试、交接与部署文档

## 安全说明
以下非代码/敏感文件已排除，未纳入版本库：
- 营业执照、证书、公私钥（*.pem / *.jpg / *.png / *.zip）
- node_modules、miniprogram_npm、临时目录、private 配置文件

支付私钥（WXPAY_PRIVATE_KEY）与 AI_API_KEY 在代码中均通过环境变量读取，仓库中不包含真实密钥；部署时请从安全渠道单独配置。

<div align="center">

<img src="./public/icons/128.png" alt="ChatKeeper" width="96" height="96" />

# ChatKeeper

**给 ChatGPT、DeepSeek 和 Gemini 加个提问目录，把想留的对话存到本地。**

[![下载最新版本](https://img.shields.io/github/v/release/lee-max99/ChatKeeper?style=for-the-badge&label=Download&color=0969da)](https://github.com/lee-max99/ChatKeeper/releases/latest)

[下载安装包](https://github.com/lee-max99/ChatKeeper/releases/latest) · [更新记录](./CHANGELOG.md) · [问题反馈](https://github.com/lee-max99/ChatKeeper/issues)

</div>

## 🌱 为什么做 ChatKeeper

一段对话聊了几十轮，想回头找某个回答时，我往往还记得自己当时是怎么问的，却记不清要往上翻多久。

所以我把每次提问都做成了目录。点一下就能跳回原文，想整理成笔记时，勾上有用的几轮问答就能导出。

## ✨ 界面预览

ChatKeeper 支持 Chrome 和 Edge。登录 ChatGPT、DeepSeek 或 Gemini 网页版就能用，无需 API Key。

| 工具栏弹窗 | 页面提问目录 |
| :---: | :---: |
| <img src="./docs/images/popup.png" alt="工具栏里的导出本页和批量导出按钮" width="300" /> | <img src="./docs/images/questions.png" alt="提问目录和搜索框" width="290" /> |

### 一次导出多条对话

在工具栏里点「批量导出」，勾选想保存的对话，选好 HTML 或 Markdown，再点「导出 ZIP」。每条对话会单独保存成一个文件。

![勾选三条普通对话，准备导出 ZIP](./docs/images/batch.png)

### 按 ChatGPT 项目导出

点击左侧的项目名可以查看其中的对话。勾选项目名前的复选框，就能一次选中整个项目里的对话。也可以只勾选右侧的几条。

![选中 STM32 开发项目及其中的两条对话](./docs/images/project.png)

### Gemini 对话与笔记本

在 [Gemini](https://gemini.google.com/) 打开一段对话，点开右侧的提问目录，选择 Markdown 或 HTML，点击「导出本页」。

<img src="./docs/images/gemini-single.png" alt="Gemini 提问目录与单篇导出" width="320" />

**批量导出**　展开 Gemini 侧栏，在插件工具栏里点击「批量导出」。勾选已加载的对话，点击「导出 ZIP」。

![批量导出四条 Gemini 对话](./docs/images/gemini-batch.png)

**按笔记本导出**　点击左侧的笔记本名称查看对话。勾选笔记本名称前的复选框，可以一次选中其中的对话。

![导出 Gemini 设计笔记本中的两条对话](./docs/images/gemini-notebook.png)

### 离线查找对话

普通对话和项目可以一起导出。解压 ZIP 后，打开 `index.html`，就能按标题或项目名搜索。点击标题即可打开对应的文件。

![离线首页按 STM32 开发和普通对话分组展示五个文件](./docs/images/archive.png)

## 🚀 主要功能

| 功能 | 说明 |
| :--- | :--- |
| 提问目录 | 按顺序列出当前对话里的提问，输入关键词筛选，点击跳转到原文。 |
| 选择问答 | 可以挑几轮不连续的问答，也可以按序号范围选取。 |
| Markdown | 把选中的问答或整段对话导出为 Markdown，方便整理笔记。 |
| 离线 HTML | 用浏览器打开就能看，带目录和搜索，尽量保留图片、表格和图表。 |
| 批量导出 | 按标题搜索并勾选多条对话，打包成 ZIP。解压后打开 `index.html` 就能搜索和浏览。 |
| 项目导出 | 支持按文件夹整理自己创建的 ChatGPT 项目中的对话，不包含项目文件。 |

## 🧩 安装

### [下载 ChatKeeper 最新版本](https://github.com/lee-max99/ChatKeeper/releases/latest)

### 安装步骤

1. 在 [Releases](https://github.com/lee-max99/ChatKeeper/releases/latest) 下载 `ChatKeeper-版本号.zip`，解压到一个固定目录。
2. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的目录。
4. 刷新已打开的 [ChatGPT](https://chatgpt.com/)、[DeepSeek](https://chat.deepseek.com/) 或 [Gemini](https://gemini.google.com/) 页面。

### 更新插件

请保留解压目录。更新时，用新版文件覆盖原目录，在扩展管理页重新加载 ChatKeeper，再刷新对话页面。

## 📖 怎么用

- **找一条回答**　点开页面右侧的目录，搜一下提问里的关键词，点击对应条目。
- **导出整段对话**　在浏览器工具栏点击 ChatKeeper，选择 Markdown 或 HTML，点击「导出本页」。
- **只保存几轮问答**　在目录里进入选择模式，勾选问答，选好格式后点击「导出所选」。
- **批量备份对话**　在工具栏点击「批量导出」，勾选需要保存的对话或项目，点击「导出 ZIP」。

### 导出格式怎么选

| 格式 | 适用场景 |
| :--- | :--- |
| Markdown | 整理笔记、二次编辑、导入笔记软件。 |
| HTML | 离线阅读，尽量保留图片和图表。 |

建议等回答生成完再导出。临时对话和分享页暂不支持。复杂交互组件会尽量保存为静态内容，部分原图和附件可能无法保存。

## 🔒 隐私

对话在浏览器本地处理。ChatKeeper 不会把对话上传到第三方服务器，也不保存登录令牌。除了浮窗位置、开关和导出格式，批量导出还会在本地缓存对话标题、ID 等目录信息。

[隐私说明](./docs/privacy.md)

## 💬 问题反馈

使用过程中遇到问题，或者有什么想要的功能，欢迎提 [Issue](https://github.com/lee-max99/ChatKeeper/issues)。

如果觉得这个插件还不错，也欢迎点个 ⭐ Star。

## 💖 赞助

如果这个ChatKeeper 对你有帮助的话，欢迎请我喝杯coffee~

<details>
  <summary><picture><img src="./docs/images/wechat-tip.svg" alt="微信赞赏，点击展开或收起二维码" width="268" /></picture></summary>

  <p align="center">
    <img src="./docs/images/sponsor.jpg" alt="微信赞赏码" width="420" />
  </p>
</details>

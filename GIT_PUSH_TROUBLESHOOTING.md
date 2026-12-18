# Git 添加远程仓库并推送 `master` 问题解决总结

## 一、背景与目标

本地项目目录：`E:\DataSampling`

远程仓库地址：`https://github.com/Lcan2020Work/DataSampling.git`

目标：为本地仓库添加 `origin`，提交 `README.md`，并将本地 `master` 分支推送到远程仓库。

---

## 二、遇到的问题

### 1. 本地仓库没有配置远程地址

执行检查命令：

```powershell
git remote -v
git branch -vv
git config --list --show-origin
```

现象：

- `git remote -v` 没有任何输出；
- `.git/config` 中不存在 `[remote "origin"]`；
- `master` 分支没有 upstream 跟踪分支。

结论：**不是 `master` / `main` 分支名不匹配导致无法推送，而是本地仓库根本没有配置远程仓库。**

### 2. 本地分支与远程默认分支不一致

为仓库添加 `origin` 后，发现远程仓库存在默认分支 `main`，且其历史为一次 `Initial commit`：

```text
* 30fea95 (origin/main) Initial commit   # 仅含一个简短的 README.md
```

而本地 `master` 提交历史为：

```text
* fab6494 (master) docs: add data update guide
* 705e618 feat(core): 初始化数据采样可视化项目核心模块
```

两者属于**无共同祖先的独立历史**，直接推送或合并会受到限制。

### 3. 直连 GitHub 443 端口超时

直接执行推送时出现：

```text
fatal: unable to access 'https://github.com/Lcan2020Work/DataSampling.git/':
Failed to connect to github.com port 443 after 22402 ms: Couldn't connect to server
```

排查发现：

- `github.com` DNS 可以解析；
- 直连 TCP 443 不通；
- Windows 系统已配置代理：
  - `ProxyEnable = 1`
  - `ProxyServer = 10.192.197.20:8888`

Git 默认没有自动使用 Windows 系统代理，因此需要为 Git 配置代理。

---

## 三、解决步骤

### 步骤 1：添加远程仓库 `origin`

```powershell
git remote add origin https://github.com/Lcan2020Work/DataSampling.git
git remote -v
```

确认输出：

```text
origin  https://github.com/Lcan2020Work/DataSampling.git (fetch)
origin  https://github.com/Lcan2020Work/DataSampling.git (push)
```

### 步骤 2：提交 `README.md`

```powershell
git add README.md
git commit -m "docs: add data update guide"
```

提交成功，生成提交 `fab6494`。

### 步骤 3：为当前仓库配置 Git 代理

先验证代理可用：

```powershell
git -c http.proxy=http://10.192.197.20:8888 `
    -c https.proxy=http://10.192.197.20:8888 `
    ls-remote --heads origin
```

能够返回远程分支后，将代理写入当前仓库的本地配置：

```powershell
git config http.proxy http://10.192.197.20:8888
git config https.proxy http://10.192.197.20:8888
git config --get-regexp '^(http|https)\.proxy$'
```

说明：该配置只对当前仓库生效，不会影响其他仓库；代理地址来自本机网络环境，如果后续代理变更需要同步修改。

### 步骤 4：拉取并查看远程分支

```powershell
git fetch origin
git branch -avv
git log --oneline --graph --decorate --all
```

确认远程存在 `origin/main`，且与本地 `master` 为无共同祖先的独立历史。

### 步骤 5：恢复并确认本地分支为 `master`

操作过程中本地分支曾被改名为 `main`，为保持与目标一致，改回 `master`：

```powershell
git branch -M master
git status --short --branch
```

### 步骤 6：合并远程 `main` 历史（不使用强制推送）

为了在不覆盖远程历史的情况下同步 `main`，使用 `--allow-unrelated-histories` 合并远程 `main`：

```powershell
git merge --allow-unrelated-histories origin/main
```

此时 `README.md` 出现 `CONFLICT (add/add)`（远程是简短初始 README，本地是完整说明文档）。

保留本地完整版 `README.md`：

```powershell
git checkout --ours README.md
git add README.md
git commit --no-edit
```

生成合并提交 `0e8bb33`，其父提交同时包含本地 `fab6494` 和远程 `30fea95`，因此可以基于远程 `main` 做正常快进推送，无需强推。

### 步骤 7：推送本地 `master` 到远程 `main` 和 `master`

```powershell
git push origin master:main master:master
```

推送结果：

```text
30fea95..0e8bb33  master -> main
fab6494..0e8bb33  master -> master
```

推送过程中出现过提示：

```text
git: 'credential-manager-core' is not a git command.
```

但认证凭据已缓存，推送实际成功，不影响结果。如后续频繁出现，可检查本机 Git Credential Manager 安装情况或将 credential helper 调整为可用的 `manager`。

### 步骤 8：验证结果

```powershell
git ls-remote --heads origin
git branch -vv
git status --short --branch
```

最终结果：

- `origin/main` 与 `origin/master` 均指向 `0e8bb33`；
- 本地 `master` 与远程 `origin/master` 同步；
- 工作区干净；
- GitHub 默认分支 `main` 已包含完整项目内容。

---

## 四、关键经验总结

1. **先判断是“没有 remote”还是“分支不匹配”**：`git remote -v` 为空说明还没配置远程仓库，与 `master`/`main` 名称无关。
2. **Git 推送超时不一定是仓库问题**：需要同时检查 DNS、TCP 443 连通性、系统代理以及 Git 自身的 `http.proxy` / `https.proxy` 配置。
3. **不要直接强推远程默认分支**：当本地与远程历史无共同祖先时，优先使用 `git merge --allow-unrelated-histories` 合并历史后再正常推送；必须保留其中一方的文件时，在冲突处理中明确选择 `--ours` 或 `--theirs`。
4. **多分支同步要核对 refspec**：本地分支叫 `master`，远程默认分支叫 `main` 时，可使用 `git push origin master:main` 将本地分支推送到远程 `main`。

---

## 五、后续日常推送速查

代理已配置好，后续可以直接执行：

```powershell
git status
git add -A
git commit -m "说明本次修改"
git push origin master
```

如需同步更新 GitHub 默认分支 `main`：

```powershell
git push origin master:main
```

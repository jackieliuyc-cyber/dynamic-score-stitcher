# 许愿池

入口：https://ordinarymuse.cn/score/wishes.html；乐谱页反馈区域下方提供入口。

提交默认待审核；审核公开后展示收集中(open)、计划中(planned)、开发中(doing)、已实现(done)。pending 与 hidden 不对访客展示。公开接口没有管理入口；管理通过 SSH/Workbench 运行命令。

```sh
sudo python3 h5/wishes.py --database /var/lib/ordinarymuse-wishes/wishes.sqlite3 --list
sudo python3 h5/wishes.py --database /var/lib/ordinarymuse-wishes/wishes.sqlite3 --id 1 --set-status open
sudo python3 h5/wishes.py --database /var/lib/ordinarymuse-wishes/wishes.sqlite3 --id 1 --set-status doing
sudo python3 h5/wishes.py --database /var/lib/ordinarymuse-wishes/wishes.sqlite3 --id 1 --set-status hidden
```

列表在服务器内包含未审核正文，需先检查隐私和不适当内容再公开。隐藏是可恢复的；没有公开删除或管理接口。上线不预置示例或测试愿望。

浏览器生成随机标记，服务端 HMAC 后存储；来源地址只保留按天 HMAC，用于限流，不存原始 IP。每来源或浏览器每天最多 5 条愿望、60 个支持；Nginx另做请求限流。无登录的防重复支持是尽力限制，不是实名一人一票，清除浏览器数据、换浏览器或网络可能绕过。后台状态修改不触发反馈邮件。

本地预览：

```sh
python3 h5/serve.py --host 127.0.0.1 --port 8799 --wishes-db /tmp/wishes-preview.sqlite3
```

测试：`python3 -m unittest discover -s h5/tests -p test_wishes.py -v`。本地数据库与公网数据库分开。

部署保存上线前 index.html 和 nginx 配置的私有备份；Nginx校验通过后热重载。许愿池独立回环服务8790，无新增公网端口。

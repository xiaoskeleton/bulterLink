# 小云 Agent 接入协议

## 注册和选用

从宿主终端打开「模型资源 → Agent 网关」，选择可用节点并生成十分钟内有效的单次邀请。Agent 使用该邀请向宿主网关 POST /register，带 Authorization: Bearer <invitation> 和 Content-Type: application/json。

- 本机或内网 Agent 提交 {}，取得 id、token 和技能说明。宿主网关的默认地址为电脑 http://127.0.0.1:18900/agent-gateway/v1，手机 http://127.0.0.1:18880/agent-gateway/v1。Agent 在其他主机运行时，可通过受控隧道访问宿主的回环网关。已组网设备可使用该宿主发布的 Agent 模型。宿主或 Agent 离线时，按节点优先级切换后续模型。
- 公网 Agent 提交 {"endpoint":"https://agent.example.com/xiaoyun","model":"agent-model-id","apiKey":"<专用凭据>"}。返回接入 id 和技能说明。也可手动在「模型资源 → 添加模型接入」选择「小云公网 Agent」。网关定义随家庭配置同步，凭据经独立加密授权接口同步。家庭设备收到配置与凭据后直接访问该 HTTPS 地址。

在「信息流 → 对应处理节点 → 模型优先级」添加 Agent 并保存。Agent 当前可以用于快速、深度、归档、压缩节点，接入时选定适用范围。媒体分析、转写和合成选择对应能力的模型。

## 宿主网关协议

注册后，POST 请求使用 Authorization: Bearer <id>.<token> 和 JSON 正文。

- POST /manifest，正文 {}。返回协议版本、接口和技能说明。
- POST /claim，正文 {}。约每秒轮询一次。无任务返回 {"job":null}。有任务返回 {"job":{"id":"...","stage":"deep","deadline":1234567890000,"request":{...}}}。deadline 为 Unix 毫秒。request.messages 包含当前提示词和上下文，request.tools 包含本轮工具的名称、说明和 JSON Schema。
- POST /tool，正文 {"id":"...","call_id":"本任务内唯一标识","name":"read_file","arguments":{"path":"总览.md"}}。网关返回工具结果。可以在 Agent 内把结果交回当前会话，再决定接下来的操作。读写文件和调用家庭 API 使用同一工具接口，遵循本轮提供的权限和版本字段。
- POST /complete，正文 {"id":"...","reply":"最终结果","ignored":false}。可选 usage，含 prompt_tokens、completion_tokens、total_tokens。失败时提交 {"id":"...","failed":true}。

工具调用和任务完成都绑定领取方和任务。重复提交相同工具标识与参数只返回已有回执。工具开始执行后，连接失败会保留已执行回执，停止自动切换以防重做。

## 公网 Agent 服务协议

公网服务实现下列两个 POST 接口，使用注册时提供的专用 Bearer 凭据。所有请求由使用此模型的家庭设备发起。公网 Agent 可在自己的会话中保留任务状态，通过下次 /next 获取工具回执，无需访问家庭内网。

1. POST <endpoint>/start，正文包含 protocol（xiaoyun-cloud-agent-v1）、model、stage、request 和 skills。返回 {"id":"任务标识"}。
2. POST <endpoint>/next，正文 {"id":"任务标识"}。返回 {"type":"pending"}、{"type":"tool","call_id":"唯一标识","name":"read_file","arguments":{"path":"总览.md"}}，或 {"type":"done","reply":"最终结果","ignored":false,"usage":{...}}。执行失败返回 {"type":"failed"}。收到 tool 后，家庭设备在下次 /next 携带 {"id":"任务标识","tool_result":{"call_id":"唯一标识","receipt":{...}}}。
3. 服务按调用方凭据和任务标识隔离会话。相同 call_id 的回执可去重。单次请求最长约 25 秒，整轮最多约 180 秒。任务过期后清除其上下文。

## 本机 Codex 示例

运行 node tools/codex-agent-worker.mjs <本机配置文件>。文件包含 gateway、invitation、executable、codexHome、workspace，可选 model、proxyUrl。codexHome 指向已登录的专用 Codex 目录，workspace 指向专用工作目录。Worker 主动注册并在本机保存自己的凭据，读取技能说明，然后使用 Codex App Server 在一次会话里处理任务。每次动态工具调用直接提交网关，回执返回同一 Codex 会话。电脑服务可以从其数据目录中的 agent-codex-worker.json 自动启动该 Worker。
 
## 可信内网 Agent

注册时提交 {"scope":"lan","endpoint":"https://agent.home.arpa/xiaoyun","model":"agent-id","apiKey":"<专用凭据>"}，或在模型资源选择「小云内网直连 Agent」。地址必须由家庭设备解析到私有网络，HTTPS 证书须受调用设备信任。家庭设备同步地址和授权后各自访问内网 Agent，首次登记设备无需持续在线。

注册响应的 management 包含可用地址、长期管理 key 和 manifest_url。稳定的目录路径是 /agent-gateway/v1/manage/<接入ID>/manifest。接口变更时重新查询它；目录返回当前家庭接口、参数、Wiki 分页规则和可用的备用终端地址。Agent 可以随时分页读取、编辑完整 Wiki，或使用目录中的家庭管理 API。删除模型接入或更换凭据会撤销旧授权。设备写入仍遵守家庭租约，Wiki 编辑需要版本检查。

查询目录时，对 manifest_url POST 加密空 JSON 对象 {}。调用接口时，对同一个地址去掉 /manifest 后 POST 加密的 {"operation":"file.read","data":{"path":"总览.md","offset":0}}。回执解密后取 result，错误在 error 字段。写 Wiki 先读取 clock，再提供 expected_clock。

家中设备向内网 Agent 派单时，只 POST <endpoint>/start。正文含 protocol（xiaoyun-lan-agent-v1）、id、model、stage、request、skills 与 management。Agent 持久接收后立即返回 {"accepted":true,"id":"收到的任务ID"}，随后自行执行。该确认表示收到任务。工具可直接通过持续授权的管理地址调用。内网异步接入用于快速和深度节点，归档和压缩需要最终结果。

管理 API 使用接入独立的加密封包。把 management.key 当作 UTF-8 字符串，AES-256 密钥为 SHA-256(key)，Authorization 为 Bearer 后接 SHA-256("mesh-auth:"+key) 的十六进制。随机 12 字节 IV，AES-256-GCM 的 AAD 为完整 HTTP 路径，不含主机或查询。JSON 正文为 {"sealed":"..."}，sealed 是 IV、密文、16 字节 GCM tag 拼接后的 Base64。回执采用同样封包。家庭组网密钥不需要提供。

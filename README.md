# VegaTest

最小 W3C Media **URL mode** 播测工程，用来对比 Flix Pro（Cloud App Streaming）与自研 Vega App 对 HTTP 裸
`.ts` 的差异。

## 已配置

- `@amazon-devices/react-native-w3cmedia` + `VideoPlayer` + `KeplerVideoSurfaceView`
- `manifest.toml`：媒体服务、`com.amazon.privilege.network.internet`、
  `[network-traffic-policy.cleartext] allowed-domains = ["*"]`
- 默认测试地址：见 `src/App.tsx` 里的 `DEFAULT_URL`

## 命令

```bash
cd /Users/liuhui/work/VegaTsPlayerLab
npm install
npm run build:debug

# 设备为 Fire Stick Vega (armv7)
vega run-app \
  build/private/kepler/@amazon-devices/vegatsplayerlab/undefined/vega/armv7/Debug/@amazon-devices/vegatsplayerlab_armv7.vpkg \
  com.liuhui.vegatsplayerlab.main \
  --deviceId 192.168.6.104:5555
```

## 看日志

```bash
adb -s 192.168.6.104:5555 shell 'loggingctl tail' | grep -E 'VegaTsPlayerLab|W3CMEDIA|MEDIA_PLAYER|isUriSchemeSecure|set_src_uri'
```

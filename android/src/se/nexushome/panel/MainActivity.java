package se.nexushome.panel;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.util.List;
import org.json.JSONObject;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/**
 * NEXUS Home - app de kiosko propia.
 * Muestra el panel a pantalla completa, mantiene la pantalla encendida,
 * permite micrófono y sonido sin toques, y ofrece a la página una pequeña
 * interfaz (window.NexusAndroid) para el brillo y abrir los ajustes de Android.
 */
public class MainActivity extends Activity {

    // build.ps1 cambia este valor por el de android/host.txt (tu Worker de Cloudflare)
    private static final String HOST = "NEXUS_HOST_PLACEHOLDER";
    private static final String HOME_URL = "https://" + HOST + "/";
    private static final int REQ_MIC = 1;
    private static final long RETRY_MS = 15000;

    private FrameLayout root;
    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);   // se ve sobre la pantalla de bloqueo
            setTurnScreenOn(true);
        }
        w.getDecorView().setBackgroundColor(Color.parseColor("#15171a"));

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#15171a"));
        setContentView(root);

        WebView.setWebContentsDebuggingEnabled(true); // mantenimiento desde el PC por USB
        createWebView();
        web.loadUrl(startUrl(getIntent()));

        // Micrófono ("Oye NEXUS") y cámara (sensor de presencia)
        java.util.List<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_MIC);
    }

    // Vinculación inicial: adb shell am start ... --es pair <clave>
    private String startUrl(Intent intent) {
        String pair = intent != null ? intent.getStringExtra("pair") : null;
        if (pair != null && pair.matches("[a-fA-F0-9]{32,128}")) return HOME_URL + "#token=" + pair;
        return HOME_URL;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void createWebView() {
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#15171a"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // alarmas y voz sin tocar la pantalla
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        // El panel se diseña al 100 %: el tamaño de letra de Android (p. ej. 110 %) lo descuadraba.
        // Solo afecta a NEXUS; el resto de la tablet sigue con su ajuste.
        s.setTextZoom(100);

        web.addJavascriptInterface(new Bridge(), "NexusAndroid");

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                // Solo nuestro panel puede usar el micrófono y la cámara
                Uri origin = request.getOrigin();
                if (origin != null && HOST.equals(origin.getHost())) {
                    java.util.List<String> ok = new java.util.ArrayList<>();
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) || PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) ok.add(r);
                    }
                    if (ok.isEmpty()) runOnUiThread(request::deny);
                    else runOnUiThread(() -> request.grant(ok.toArray(new String[0])));
                } else {
                    request.deny();
                }
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                // No se navega fuera del panel
                return !HOST.equals(req.getUrl().getHost());
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) {
                    view.loadData(offlinePage(), "text/html; charset=utf-8", "utf-8");
                    handler.postDelayed(() -> web.loadUrl(HOME_URL), RETRY_MS);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // Si el motor web se cae (poca memoria), se recrea en lugar de cerrar la app
                root.removeView(web);
                web.destroy();
                createWebView();
                web.loadUrl(HOME_URL);
                return true;
            }
        });

        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    private String offlinePage() {
        return "<html><body style='margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:#15171a;color:#8b9097;font-family:sans-serif;font-size:28px'>"
                + "Sin conexión. Reintentando…</body></html>";
    }

    /** Interfaz para la página: window.NexusAndroid */
    private class Bridge {
        // ---------- Tele: órdenes a la TV Box Android por ADB en la red de la casa ----------
        // Solo órdenes de una lista fija (teclas, apps conocidas, búsqueda en YouTube): la página
        // no puede ejecutar comandos libres en la TV Box.
        private final AdbClient adb = new AdbClient(MainActivity.this);
        private final java.util.concurrent.ExecutorService tvPool = java.util.concurrent.Executors.newSingleThreadExecutor();

        private String tvShell(String action, String arg) {
            String key;
            switch (action) {
                case "on": return "input keyevent KEYCODE_WAKEUP; sleep 1; cmd hdmi_control onetouchplay";
                case "off": return "input keyevent KEYCODE_SLEEP";
                case "volup": case "voldown": {
                    int n = 1;
                    try { n = Math.max(1, Math.min(10, Integer.parseInt(arg))); } catch (Exception e) { /* 1 */ }
                    String k = action.equals("volup") ? "KEYCODE_VOLUME_UP" : "KEYCODE_VOLUME_DOWN";
                    StringBuilder b = new StringBuilder();
                    for (int i = 0; i < n; i++) b.append(i > 0 ? "; " : "").append("input keyevent ").append(k);
                    return b.toString();
                }
                case "mute": key = "KEYCODE_VOLUME_MUTE"; break;
                case "playpause": key = "KEYCODE_MEDIA_PLAY_PAUSE"; break;
                case "home": key = "KEYCODE_HOME"; break;
                case "back": key = "KEYCODE_BACK"; break;
                case "up": key = "KEYCODE_DPAD_UP"; break;
                case "down": key = "KEYCODE_DPAD_DOWN"; break;
                case "left": key = "KEYCODE_DPAD_LEFT"; break;
                case "right": key = "KEYCODE_DPAD_RIGHT"; break;
                case "ok": key = "KEYCODE_DPAD_CENTER"; break;
                case "state": return "dumpsys power | grep -m1 mWakefulness=";
                case "app": {
                    String pkg;
                    switch (arg == null ? "" : arg) {
                        case "youtube": pkg = "com.google.android.youtube.tv"; break;
                        case "netflix": pkg = "com.netflix.ninja"; break;
                        case "disney": pkg = "com.disney.disneyplus"; break;
                        case "music": pkg = "com.google.android.youtube.tvmusic"; break;
                        case "spotify": pkg = "com.spotify.tv.android"; break;
                        default: return null;
                    }
                    return "monkey -p " + pkg + " -c android.intent.category.LEANBACK_LAUNCHER 1";
                }
                case "search": {
                    // Búsqueda de Google TV en todas las apps (Netflix, Disney+, YouTube…): muestra dónde verlo
                    String q = arg == null ? "" : arg.replaceAll("[^\\p{L}\\p{N} ]", " ").replaceAll("\\s+", " ").trim();
                    if (q.isEmpty() || q.length() > 80) return null;
                    return "am start -a android.search.action.GLOBAL_SEARCH --es query '" + q + "'";
                }
                case "ytsearch": {
                    String q = arg == null ? "" : arg.replaceAll("[^\\p{L}\\p{N} ]", " ").trim();
                    if (q.isEmpty() || q.length() > 80) return null;
                    String enc;
                    try { enc = java.net.URLEncoder.encode(q, "UTF-8").replace("+", "%20"); } catch (Exception e) { return null; }
                    return "am start -a android.intent.action.VIEW -d 'https://www.youtube.com/results?search_query=" + enc + "' com.google.android.youtube.tv";
                }
                default: return null;
            }
            return "input keyevent " + key;
        }

        private boolean privateIp(String h) {
            return h != null && h.matches("^(10\\.\\d{1,3}|192\\.168|172\\.(1[6-9]|2\\d|3[01]))\\.\\d{1,3}\\.\\d{1,3}$");
        }

        private void tvDone(String id, boolean ok, String text) {
            String safe = id.replaceAll("[^A-Za-z0-9_-]", "");
            String json = JSONObject.quote(text == null ? "" : text);
            runOnUiThread(() -> web.evaluateJavascript("window.NexusTV&&NexusTV.done('" + safe + "'," + ok + "," + json + ")", null));
        }

        @JavascriptInterface
        public boolean tvCommand(final String host, final String action, final String arg, final String id) {
            final String cmd = tvShell(action, arg);
            if (cmd == null || !privateIp(host)) return false;
            tvPool.execute(() -> {
                try { tvDone(id, true, adb.shell(host, 5555, cmd, 8000)); }
                catch (Exception e) { tvDone(id, false, String.valueOf(e.getMessage())); }
            });
            return true;
        }

        // Busca la TV Box en la red (puerto 5555 abierto) y devuelve su IP
        @JavascriptInterface
        public void tvFind(final String id) {
            new Thread(() -> {
                String found = "";
                try {
                    WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                    int ip = wm.getConnectionInfo().getIpAddress();
                    String base = (ip & 0xff) + "." + ((ip >> 8) & 0xff) + "." + ((ip >> 16) & 0xff) + ".";
                    final String[] hit = {null};
                    java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(32);
                    for (int i = 1; i < 255; i++) {
                        final String h = base + i;
                        pool.execute(() -> {
                            if (hit[0] != null) return;
                            try (java.net.Socket s = new java.net.Socket()) {
                                s.connect(new java.net.InetSocketAddress(h, 5555), 400);
                                synchronized (hit) { if (hit[0] == null) hit[0] = h; }
                            } catch (Exception e) { /* nada en esa IP */ }
                        });
                    }
                    pool.shutdown();
                    pool.awaitTermination(15, java.util.concurrent.TimeUnit.SECONDS);
                    if (hit[0] != null) found = hit[0];
                } catch (Exception e) { /* sin Wi-Fi */ }
                tvDone(id, !found.isEmpty(), found);
            }).start();
        }

        // ---------- Luces Shelly (API local Gen2/Gen3 en la red de la casa) ----------
        // Solo órdenes fijas (estado, prender/apagar, brillo, tono, identificar, nombre) y solo a IPs privadas.
        private final java.util.concurrent.ExecutorService lightPool = java.util.concurrent.Executors.newFixedThreadPool(4);

        // HTTP mínimo por socket: la app no permite HTTP sin cifrar en general; esto solo habla con IPs privadas
        private String httpLocal(String ip, String reqMethod, String path, String body, int timeout) throws Exception {
            try (java.net.Socket s = new java.net.Socket()) {
                s.connect(new java.net.InetSocketAddress(ip, 80), timeout);
                s.setSoTimeout(timeout);
                byte[] b = body == null ? new byte[0] : body.getBytes("UTF-8");
                String head = reqMethod + " " + path + " HTTP/1.0\r\nHost: " + ip + "\r\nConnection: close\r\n"
                        + (body == null ? "" : "Content-Type: application/json\r\nContent-Length: " + b.length + "\r\n") + "\r\n";
                java.io.OutputStream o = s.getOutputStream();
                o.write(head.getBytes("UTF-8")); o.write(b); o.flush();
                java.io.InputStream in = s.getInputStream();
                java.io.ByteArrayOutputStream r = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096]; int n;
                while ((n = in.read(buf)) > 0 && r.size() < 65536) r.write(buf, 0, n);
                String all = r.toString("UTF-8");
                int k = all.indexOf("\r\n\r\n");
                if (!all.startsWith("HTTP/1.") || k < 0) throw new Exception("respuesta no válida");
                return all.substring(k + 4);
            }
        }

        private String shellyPost(String ip, String method, JSONObject params, int timeout) throws Exception {
            JSONObject body = new JSONObject().put("id", 1).put("method", method).put("params", params == null ? new JSONObject() : params);
            JSONObject r = new JSONObject(httpLocal(ip, "POST", "/rpc", body.toString(), timeout));
            if (r.has("error")) throw new Exception(r.getJSONObject("error").optString("message", "error"));
            return r.optJSONObject("result") == null ? "{}" : r.getJSONObject("result").toString();
        }

        private String shellyGet(String ip, String path, int timeout) throws Exception {
            return httpLocal(ip, "GET", path, null, timeout);
        }

        private void lightDone(String id, boolean ok, String text) {
            String safe = id.replaceAll("[^A-Za-z0-9_-]", "");
            String json = JSONObject.quote(text == null ? "" : text);
            runOnUiThread(() -> web.evaluateJavascript("window.NexusLights&&NexusLights.done('" + safe + "'," + ok + "," + json + ")", null));
        }

        // action: status | set (arg JSON: on, brightness 0-100, ct 2700-6500, transition s) | toggle | identify | name (arg texto)
        @JavascriptInterface
        public boolean lightCommand(final String ip, final String action, final String arg, final String id) {
            if (!privateIp(ip)) return false;
            final String method; final JSONObject params = new JSONObject();
            try {
                params.put("id", 0);
                switch (action) {
                    case "status": method = "CCT.GetStatus"; break;
                    case "toggle": method = "CCT.Toggle"; break;
                    case "identify": method = "CCT.GetStatus"; break;
                    case "set": {
                        method = "CCT.Set";
                        JSONObject a = new JSONObject(arg == null ? "{}" : arg);
                        if (a.has("on")) params.put("on", a.getBoolean("on"));
                        if (a.has("brightness")) params.put("brightness", Math.max(1, Math.min(100, a.getInt("brightness"))));
                        if (a.has("ct")) params.put("ct", Math.max(2700, Math.min(6500, a.getInt("ct"))));
                        if (a.has("transition")) params.put("transition_duration", Math.max(0, Math.min(30, a.getDouble("transition"))));
                        break;
                    }
                    case "name": {
                        method = "Sys.SetConfig";
                        String n = arg == null ? "" : arg.replaceAll("[^\\p{L}\\p{N} _-]", "").trim();
                        if (n.length() > 40) n = n.substring(0, 40);
                        params.remove("id");
                        params.put("config", new JSONObject().put("device", new JSONObject().put("name", n.isEmpty() ? JSONObject.NULL : n)));
                        break;
                    }
                    default: return false;
                }
            } catch (Exception e) { return false; }
            lightPool.execute(() -> {
                try {
                    if (action.equals("identify")) {
                        // Parpadea 3 veces y vuelve como estaba, para saber cuál es cuál
                        JSONObject st = new JSONObject(shellyPost(ip, "CCT.GetStatus", new JSONObject().put("id", 0), 4000));
                        boolean was = st.optBoolean("output");
                        for (int i = 0; i < 3; i++) {
                            shellyPost(ip, "CCT.Set", new JSONObject().put("id", 0).put("on", true).put("brightness", 100).put("transition_duration", 0), 4000);
                            Thread.sleep(450);
                            shellyPost(ip, "CCT.Set", new JSONObject().put("id", 0).put("on", false).put("transition_duration", 0), 4000);
                            Thread.sleep(450);
                        }
                        shellyPost(ip, "CCT.Set", new JSONObject().put("id", 0).put("on", was).put("brightness", Math.max(1, st.optInt("brightness", 100))).put("transition_duration", 0), 4000);
                        lightDone(id, true, "{}");
                        return;
                    }
                    lightDone(id, true, shellyPost(ip, method, params, 4000));
                }
                catch (Exception e) { lightDone(id, false, String.valueOf(e.getMessage())); }
            });
            return true;
        }

        // Busca equipos Shelly Gen2/Gen3 en la red (luces y enchufes). Uno por canal:
        // [{ip, id, dev, model, name, kind: light|plug, comp: cct|light|switch, cid, on, brightness, ct, power, energy}]
        @JavascriptInterface
        public void lightScan(final String id) {
            new Thread(() -> {
                final org.json.JSONArray out = new org.json.JSONArray();
                try {
                    WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
                    int ip = wm.getConnectionInfo().getIpAddress();
                    String base = (ip & 0xff) + "." + ((ip >> 8) & 0xff) + "." + ((ip >> 16) & 0xff) + ".";
                    java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(32);
                    for (int i = 1; i < 255; i++) {
                        final String h = base + i;
                        pool.execute(() -> {
                            try {
                                JSONObject d = new JSONObject(shellyGet(h, "/shelly", 2500));
                                if (d.optInt("gen", 0) < 2) return;
                                JSONObject all = new JSONObject(shellyPost(h, "Shelly.GetStatus", null, 3000));
                                String dev = d.optString("id"), name = d.isNull("name") ? "" : d.optString("name");
                                java.util.Iterator<String> keys = all.keys();
                                while (keys.hasNext()) {
                                    String k = keys.next();
                                    String[] p = k.split(":");
                                    if (p.length != 2 || !(p[0].equals("cct") || p[0].equals("light") || p[0].equals("switch"))) continue;
                                    JSONObject st = all.getJSONObject(k);
                                    int cid = Integer.parseInt(p[1]);
                                    JSONObject ae = st.optJSONObject("aenergy");
                                    JSONObject o = new JSONObject().put("ip", h).put("id", cid == 0 ? dev : dev + "-" + cid).put("dev", dev)
                                            .put("model", d.optString("model")).put("name", name)
                                            .put("kind", p[0].equals("switch") ? "plug" : "light").put("comp", p[0]).put("cid", cid)
                                            .put("on", st.optBoolean("output")).put("brightness", st.optInt("brightness"))
                                            .put("ct", st.optInt("ct")).put("power", st.optDouble("apower", 0));
                                    if (ae != null) o.put("energy", ae.optDouble("total", 0));
                                    synchronized (out) { out.put(o); }
                                }
                            } catch (Exception e) { /* nada o no es Shelly */ }
                        });
                    }
                    pool.shutdown();
                    pool.awaitTermination(20, java.util.concurrent.TimeUnit.SECONDS);
                } catch (Exception e) { /* sin Wi-Fi */ }
                lightDone(id, true, out.toString());
            }).start();
        }

        // Llamada RPC a un equipo Shelly de la casa, solo con métodos de una lista fija y solo a IPs privadas.
        // Las programaciones solo pueden prender, apagar o ajustar luces y enchufes.
        private final java.util.Set<String> RPC_OK = new java.util.HashSet<>(java.util.Arrays.asList(
                "Shelly.GetStatus", "Sys.GetConfig", "Sys.GetStatus", "Sys.SetConfig",
                "CCT.GetStatus", "CCT.Set", "CCT.Toggle", "Light.GetStatus", "Light.Set", "Light.Toggle",
                "Switch.GetStatus", "Switch.Set", "Switch.Toggle", "Switch.GetConfig",
                "Schedule.List", "Schedule.Create", "Schedule.Update", "Schedule.Delete"));
        private final java.util.Set<String> CALL_OK = new java.util.HashSet<>(java.util.Arrays.asList(
                "CCT.Set", "CCT.Toggle", "Light.Set", "Light.Toggle", "Switch.Set", "Switch.Toggle"));

        @JavascriptInterface
        public boolean shellyRpc(final String ip, final String method, final String params, final String id) {
            if (!privateIp(ip) || !RPC_OK.contains(method)) return false;
            final JSONObject p;
            try {
                p = new JSONObject(params == null || params.isEmpty() ? "{}" : params);
                if (method.equals("Sys.SetConfig")) {
                    // Solo el nombre del equipo o la zona horaria
                    JSONObject c = p.getJSONObject("config");
                    java.util.Iterator<String> it = c.keys();
                    while (it.hasNext()) { String k = it.next(); if (!k.equals("device") && !k.equals("location")) return false; }
                    if (c.has("device")) { JSONObject dv = c.getJSONObject("device"); if (dv.length() != 1 || !dv.has("name")) return false; }
                    if (c.has("location")) { JSONObject lc = c.getJSONObject("location"); if (lc.length() != 1 || !lc.has("tz")) return false; }
                }
                if (method.equals("Schedule.Create") || method.equals("Schedule.Update")) {
                    org.json.JSONArray calls = p.optJSONArray("calls");
                    if (calls != null) for (int i = 0; i < calls.length(); i++)
                        if (!CALL_OK.contains(calls.getJSONObject(i).optString("method"))) return false;
                }
            } catch (Exception e) { return false; }
            lightPool.execute(() -> {
                try { lightDone(id, true, shellyPost(ip, method, p, 5000)); }
                catch (Exception e) { lightDone(id, false, String.valueOf(e.getMessage())); }
            });
            return true;
        }

        @JavascriptInterface
        public void setBrightness(final float value) {
            // value 0..1; negativo = brillo automático del sistema
            runOnUiThread(() -> {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.screenBrightness = value < 0 ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                        : Math.max(0.01f, Math.min(1f, value));
                getWindow().setAttributes(lp);
            });
        }

        @JavascriptInterface
        public void openSystemSettings() {
            runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_SETTINGS)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));
        }

        @JavascriptInterface
        public String version() {
            return "2.2";
        }

        // ---------- Sonido con el reproductor nativo ----------
        // En esta tablet (Android 11 + WebView 140) la salida de audio de la página usa AAudio
        // y se desconecta a los pocos milisegundos de empezar ("device change"): la voz y las
        // alarmas sonaban a trozos. MediaPlayer no tiene ese fallo, así que la página le pasa
        // el audio ya hecho (MP3 o WAV en base64) y aquí se reproduce.
        private final java.util.Map<String, android.media.MediaPlayer> players = new java.util.HashMap<>();
        private int fileSeq = 0;

        @JavascriptInterface
        public boolean playAudio(final String base64, final String id, final float volume) {
            final java.io.File f;
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                f = new java.io.File(getCacheDir(), "snd" + (fileSeq++ % 8));
                try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(data); }
            } catch (Exception e) {
                return false;
            }
            runOnUiThread(() -> {
                android.media.MediaPlayer mp = new android.media.MediaPlayer();
                try {
                    mp.setAudioAttributes(new android.media.AudioAttributes.Builder()
                            .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build());
                    mp.setDataSource(f.getAbsolutePath());
                    float v = Math.max(0f, Math.min(1f, volume));
                    mp.setVolume(v, v);
                    mp.setOnCompletionListener(p -> finish(id, p));
                    mp.setOnErrorListener((p, what, extra) -> { finish(id, p); return true; });
                    mp.prepare();
                    synchronized (players) { players.put(id, mp); }
                    mp.start();
                } catch (Exception e) {
                    mp.release();
                    notifyEnded(id);
                }
            });
            return true;
        }

        private void finish(String id, android.media.MediaPlayer p) {
            synchronized (players) { players.remove(id); }
            try { p.release(); } catch (Exception ignored) { }
            notifyEnded(id);
        }

        private void notifyEnded(String id) {
            String safe = id.replaceAll("[^A-Za-z0-9_-]", "");
            runOnUiThread(() -> web.evaluateJavascript("window.NexusSound&&NexusSound.ended('" + safe + "')", null));
        }

        // ---------- Voz de Android (Google TTS): gratis, sin cuota de Cloudflare ----------
        // speechSynthesis no existe dentro de WebView; los textos largos y la reserva sin cuota
        // usan este motor del sistema.
        private android.speech.tts.TextToSpeech tts;
        private boolean ttsReady = false;

        private void ensureTts() {
            if (tts != null) return;
            tts = new android.speech.tts.TextToSpeech(MainActivity.this, status -> {
                if (status != android.speech.tts.TextToSpeech.SUCCESS) return;
                // Español de Latinoamérica (Chile o EE. UU.); el de España solo si no hay otro
                int r = android.speech.tts.TextToSpeech.LANG_NOT_SUPPORTED;
                for (String[] l : new String[][] { { "es", "CL" }, { "es", "US" }, { "es", "MX" }, { "es", "ES" } }) {
                    r = tts.setLanguage(new java.util.Locale(l[0], l[1]));
                    if (r >= android.speech.tts.TextToSpeech.LANG_AVAILABLE) break;
                }
                ttsReady = r != android.speech.tts.TextToSpeech.LANG_MISSING_DATA && r != android.speech.tts.TextToSpeech.LANG_NOT_SUPPORTED;
                tts.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                    @Override public void onStart(String id) { }
                    @Override public void onDone(String id) { notifyEnded(id); }
                    @Override public void onError(String id) { notifyEnded(id); }
                    @Override public void onStop(String id, boolean interrupted) { notifyEnded(id); }
                });
            });
        }

        // ---------- Micrófono nativo (más estable que el del WebView en esta tablet) ----------
        private NativeMic mic;
        @JavascriptInterface
        public boolean micStart() {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return false;
            if (mic == null) mic = new NativeMic(MainActivity.this, web);
            return mic.start();
        }
        @JavascriptInterface
        public void micStop() { if (mic != null) mic.stop(); }

        @JavascriptInterface
        public boolean ttsAvailable() {
            runOnUiThread(this::ensureTts);
            return ttsReady;
        }

        @JavascriptInterface
        public boolean speak(final String text, final String id) {
            if (!ttsReady) { runOnUiThread(this::ensureTts); return false; }
            runOnUiThread(() -> {
                Bundle b = new Bundle();
                b.putInt(android.speech.tts.TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
                tts.speak(text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, b, id);
            });
            return true;
        }

        @JavascriptInterface
        public void stopAudio() {
            runOnUiThread(() -> {
                if (tts != null) tts.stop();
                java.util.List<String> ids;
                synchronized (players) { ids = new java.util.ArrayList<>(players.keySet()); }
                for (String id : ids) {
                    android.media.MediaPlayer p;
                    synchronized (players) { p = players.remove(id); }
                    if (p == null) continue;
                    try { p.stop(); } catch (Exception ignored) { }
                    try { p.release(); } catch (Exception ignored) { }
                    notifyEnded(id);
                }
            });
        }

        private int savedVolume = -1;

        /** Alarma: sube el volumen multimedia al máximo mientras suena y luego lo devuelve */
        @JavascriptInterface
        public void alarmVolume(boolean loud) {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            if (am == null) return;
            if (loud) {
                if (savedVolume < 0) savedVolume = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                am.setStreamVolume(AudioManager.STREAM_MUSIC, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC), 0);
            } else if (savedVolume >= 0) {
                am.setStreamVolume(AudioManager.STREAM_MUSIC, savedVolume, 0);
                savedVolume = -1;
            }
        }

        // ---------- Widget de música (MediaSession de Spotify, YouTube...) ----------
        private MediaController activeController() {
            try {
                MediaSessionManager msm = (MediaSessionManager) getSystemService(MEDIA_SESSION_SERVICE);
                List<MediaController> list = msm.getActiveSessions(new ComponentName(MainActivity.this, MediaListener.class));
                MediaController best = null;
                for (MediaController c : list) {
                    PlaybackState st = c.getPlaybackState();
                    if (st != null && st.getState() == PlaybackState.STATE_PLAYING) return c;
                    if (best == null && c.getMetadata() != null) best = c;
                }
                return best;
            } catch (SecurityException e) {
                return null; // sin acceso a notificaciones
            }
        }

        private String artKey = "";
        private String artData = "";

        /** {"available":bool,"app","title","artist","playing","art"} ; art solo cambia con la canción */
        @JavascriptInterface
        public String mediaInfo() {
            JSONObject o = new JSONObject();
            try {
                MediaController c = activeController();
                if (c == null || c.getMetadata() == null) return o.put("available", false).toString();
                MediaMetadata md = c.getMetadata();
                PlaybackState st = c.getPlaybackState();
                String title = md.getString(MediaMetadata.METADATA_KEY_TITLE);
                String artist = md.getString(MediaMetadata.METADATA_KEY_ARTIST);
                if (artist == null) artist = md.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST);
                String key = c.getPackageName() + "|" + title;
                if (!key.equals(artKey)) {
                    artKey = key;
                    artData = "";
                    Bitmap bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
                    if (bmp == null) bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ART);
                    if (bmp != null) {
                        Bitmap small = Bitmap.createScaledBitmap(bmp, 192, 192 * bmp.getHeight() / Math.max(1, bmp.getWidth()), true);
                        ByteArrayOutputStream out = new ByteArrayOutputStream();
                        small.compress(Bitmap.CompressFormat.JPEG, 80, out);
                        artData = "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                    }
                }
                o.put("available", true)
                        .put("app", c.getPackageName())
                        .put("title", title == null ? "" : title)
                        .put("artist", artist == null ? "" : artist)
                        .put("playing", st != null && st.getState() == PlaybackState.STATE_PLAYING)
                        .put("artKey", artKey.hashCode());
                return o.toString();
            } catch (Exception e) {
                return "{\"available\":false}";
            }
        }

        @JavascriptInterface
        public String mediaArt() {
            return artData;
        }

        @JavascriptInterface
        public boolean mediaControl(String action) {
            MediaController c = activeController();
            if (c == null) return false;
            MediaController.TransportControls t = c.getTransportControls();
            switch (action) {
                case "play": t.play(); break;
                case "pause": t.pause(); break;
                case "next": t.skipToNext(); break;
                case "prev": t.skipToPrevious(); break;
                default: return false;
            }
            return true;
        }

        /** ¿Tiene NEXUS el acceso necesario para el widget de música? */
        @JavascriptInterface
        public boolean mediaAccess() {
            String flat = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
            return flat != null && flat.contains(getPackageName());
        }

        /** Abre otra app (Spotify, YouTube) con un enlace; el botón de inicio vuelve a NEXUS */
        @JavascriptInterface
        public boolean openApp(String pkg, String uri) {
            if (!"com.spotify.music".equals(pkg) && !"com.google.android.youtube".equals(pkg)) return false;
            try {
                Intent i = uri != null && !uri.isEmpty()
                        ? new Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(pkg)
                        : getPackageManager().getLaunchIntentForPackage(pkg);
                if (i == null) return false;
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Batería y Wi-Fi para los iconos del panel (JSON) */
        @JavascriptInterface
        public String status() {
            Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            int level = -1, plugged = 0, st = -1;
            if (b != null) {
                int raw = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                level = raw >= 0 && scale > 0 ? Math.round(raw * 100f / scale) : -1;
                plugged = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
                st = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            }
            boolean charging = st == BatteryManager.BATTERY_STATUS_CHARGING;
            // Conexión real por ConnectivityManager (sin permiso de ubicación);
            // la intensidad (RSSI) sí la da WifiManager.
            boolean wifi = false;
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm != null) {
                NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
                wifi = nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                        && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
            }
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
            WifiInfo wi = wm != null ? wm.getConnectionInfo() : null;
            int rssi = wi != null ? wi.getRssi() : -127;
            int bars = wifi ? (rssi > -127 ? Math.max(1, WifiManager.calculateSignalLevel(rssi, 5)) : 4) : 0;
            return "{\"battery\":" + level + ",\"plugged\":" + (plugged != 0) + ",\"charging\":" + charging
                    + ",\"wifi\":" + wifi + ",\"bars\":" + bars + "}";
        }
    }

    // ---------- pantalla completa inmersiva ----------
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                getWindow().setDecorFitsSystemWindows(false);
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemBars();
        if (web != null) web.onResume();
    }

    @Override
    protected void onPause() {
        // El panel sigue vivo (alarmas, escucha) aunque se abran los ajustes encima
        super.onPause();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String url = startUrl(intent);
        if (!url.equals(HOME_URL)) web.loadUrl(url); // nueva vinculación
    }

    @Override
    public void onBackPressed() {
        // Ignorado: el botón Atrás no saca del panel
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_MIC) web.reload();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (web != null) web.destroy();
        super.onDestroy();
    }
}

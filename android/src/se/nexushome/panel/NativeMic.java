package se.nexushome.panel;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import android.webkit.WebView;

/**
 * Micrófono nativo para «Oye NEXUS» y la conversación.
 * En la Tab A (Android 11 + WebView 140) el servicio de audio del sistema falla de vez en
 * cuando; con el micrófono del WebView (AAudio) ese fallo cerraba la app entera. Aquí se usa
 * AudioRecord: si el audio se cae, read() devuelve un error, se libera y se vuelve a abrir.
 * Entrega bloques de 4096 muestras (16 kHz, 16 bits, mono) a la página en base64.
 */
final class NativeMic {
    private static final int RATE = 16000, BLOCK = 4096;
    private final WebView web;
    private final android.app.Activity act;
    private volatile boolean running = false;
    private Thread thread;

    NativeMic(android.app.Activity act, WebView web) { this.act = act; this.web = web; }

    synchronized boolean start() {
        if (running) return true;
        running = true;
        thread = new Thread(this::loop, "NexusMic");
        thread.start();
        return true;
    }

    synchronized void stop() {
        running = false;
        if (thread != null) thread.interrupt();
        thread = null;
    }

    boolean isRunning() { return running; }

    private void loop() {
        short[] pcm = new short[BLOCK];
        byte[] bytes = new byte[BLOCK * 2];
        while (running) {
            AudioRecord rec = null;
            try {
                int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT, Math.max(min, BLOCK * 4));
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("sin micrófono");
                rec.startRecording();
                int fill = 0;
                while (running) {
                    int n = rec.read(pcm, fill, BLOCK - fill);
                    if (n < 0) throw new IllegalStateException("audio caído " + n); // p. ej. ERROR_DEAD_OBJECT
                    fill += n;
                    if (fill < BLOCK) continue;
                    for (int i = 0; i < BLOCK; i++) { bytes[2 * i] = (byte) pcm[i]; bytes[2 * i + 1] = (byte) (pcm[i] >> 8); }
                    fill = 0;
                    final String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
                    act.runOnUiThread(() -> web.evaluateJavascript("window.NexusMic&&NexusMic.feed&&NexusMic.feed('" + b64 + "')", null));
                }
            } catch (Throwable e) {
                final String msg = String.valueOf(e.getMessage()).replaceAll("[^A-Za-z0-9 áéíóúñ_-]", "");
                act.runOnUiThread(() -> web.evaluateJavascript("window.NexusLog&&NexusLog({type:'mic',msg:'" + msg + "'})", null));
            } finally {
                if (rec != null) { try { rec.stop(); } catch (Throwable ignored) { } rec.release(); }
            }
            // Se cayó el audio del sistema: esperar un poco y volver a abrir el micrófono
            if (running) { try { Thread.sleep(1500); } catch (InterruptedException ignored) { } }
        }
    }
}

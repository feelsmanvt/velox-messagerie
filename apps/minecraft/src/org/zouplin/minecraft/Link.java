package org.zouplin.minecraft;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Connexion sortante vers Zouplin, refaite toute seule après une coupure. Tout passe par un seul fil, hors du jeu. */
final class Link implements WebSocket.Listener {
    private static final int MAX_QUEUE = 300;
    private final ScheduledExecutorService io = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "Zouplin");
        t.setDaemon(true);
        return t;
    });
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final URI uri;
    private final Consumer<Map<String, Object>> receiver;
    private final ArrayDeque<String> queue = new ArrayDeque<>();
    private final StringBuilder part = new StringBuilder();
    private Map<String, Object> hello;
    private WebSocket socket;
    private boolean sending, closed, connecting;
    private int fails;
    private volatile boolean ready;
    private volatile long lastSign;

    Link(String address, Consumer<Map<String, Object>> receiver) {
        String a = address.trim().replaceAll("/+$", "");
        boolean local = a.matches("http://(localhost|127\\.0\\.0\\.1)(:\\d+)?");
        if (!a.startsWith("https://") && !local) throw new IllegalArgumentException("L'adresse de Zouplin doit commencer par https://");
        this.uri = URI.create(a.replaceFirst("^http", "ws") + "/api/minecraft/ws");
        this.receiver = receiver;
        io.scheduleWithFixedDelay(this::watch, 30, 30, TimeUnit.SECONDS);
    }

    boolean ready() {
        return ready;
    }

    /** Première phrase de chaque connexion : le code la première fois, le jeton ensuite. `null` : ne plus se connecter. */
    void start(Map<String, Object> hello) {
        io.execute(() -> {
            this.hello = hello;
            fails = 0;
            drop();
            if (hello != null) connect();
        });
    }

    /** Garde la connexion en cours, mais se présentera autrement la prochaine fois. */
    void nextTime(Map<String, Object> hello) {
        io.execute(() -> this.hello = hello);
    }

    private void connect() {
        if (closed || connecting || socket != null || hello == null) return;
        connecting = true;
        http.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(15)).buildAsync(uri, this).whenCompleteAsync((ws, err) -> {
            connecting = false;
            if (err != null || closed || hello == null) {
                if (ws != null) ws.abort();
                retry();
                return;
            }
            socket = ws;
            lastSign = System.currentTimeMillis();
            queue.addFirst(Json.write(hello));
            pump();
        }, io);
    }

    private void retry() {
        if (closed || hello == null) return;
        fails++;
        // De 5 secondes à 2 minutes, avec un peu de hasard pour que les serveurs ne reviennent pas tous ensemble.
        long wait = Math.min(120, 5L << Math.min(fails, 5));
        io.schedule(this::connect, wait + (long) (Math.random() * 5), TimeUnit.SECONDS);
    }

    private void drop() {
        ready = false;
        queue.clear();
        part.setLength(0);
        sending = false;
        if (socket != null) {
            WebSocket old = socket;
            socket = null;
            old.abort();
        }
    }

    private void lost(WebSocket ws) {
        io.execute(() -> {
            if (ws != socket) return;
            drop();
            retry();
        });
    }

    /** Zouplin envoie un signe toutes les 25 secondes : sans nouvelles, la connexion est morte. */
    private void watch() {
        if (socket != null && System.currentTimeMillis() - lastSign > 90_000) {
            drop();
            retry();
        }
    }

    void send(Map<String, Object> m) {
        if (!ready) return;
        String s = Json.write(m);
        io.execute(() -> {
            if (!ready || queue.size() > MAX_QUEUE) return;
            queue.add(s);
            pump();
        });
    }

    private void pump() {
        if (sending || socket == null || queue.isEmpty()) return;
        sending = true;
        WebSocket ws = socket;
        ws.sendText(queue.poll(), true).whenCompleteAsync((x, err) -> {
            if (ws != socket) return;
            sending = false;
            if (err != null) lost(ws);
            else pump();
        }, io);
    }

    void close() {
        io.execute(() -> {
            closed = true;
            if (socket != null) socket.sendClose(WebSocket.NORMAL_CLOSURE, "");
            ready = false;
        });
        io.shutdown();
    }

    @Override
    public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
        lastSign = System.currentTimeMillis();
        if (part.length() + data.length() < 300_000) part.append(data);
        if (last) {
            String s = part.toString();
            part.setLength(0);
            try {
                Map<String, Object> m = Json.parse(s);
                Object op = m.get("op");
                if ("LINKED".equals(op) || "READY".equals(op)) {
                    fails = 0;
                    ready = true;
                }
                receiver.accept(m);
            } catch (RuntimeException ignored) {
                // phrase illisible : on l'ignore
            }
        }
        ws.request(1);
        return null;
    }

    @Override
    public CompletionStage<?> onPing(WebSocket ws, ByteBuffer m) {
        lastSign = System.currentTimeMillis();
        ws.request(1);
        return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletionStage<?> onClose(WebSocket ws, int code, String why) {
        lost(ws);
        return null;
    }

    @Override
    public void onError(WebSocket ws, Throwable e) {
        lost(ws);
    }
}

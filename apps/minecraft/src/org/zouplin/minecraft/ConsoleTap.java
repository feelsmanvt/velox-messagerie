package org.zouplin.minecraft;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;

/** Écoute la console du serveur (Log4j). Les adresses IP sont masquées ici : elles ne quittent jamais la machine. */
final class ConsoleTap {
    private static final Pattern IP = Pattern.compile("\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b|\\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{0,4}\\b|(?:[0-9a-fA-F]{1,4}:)+:[0-9a-fA-F:]*");
    private static final Pattern COLORS = Pattern.compile("\u001B\\[[;\\d]*m|§.");
    private final ConcurrentLinkedQueue<Map<String, Object>> lines = new ConcurrentLinkedQueue<>();
    private final AtomicInteger size = new AtomicInteger();
    private Object root, appender;
    private Class<?> type;

    /** Par réflexion : la classe exacte dépend de la version du serveur. `false` si cette console ne se lit pas. */
    boolean open() {
        try {
            ClassLoader cl = org.bukkit.Bukkit.getServer().getClass().getClassLoader();
            type = Class.forName("org.apache.logging.log4j.core.Appender", true, cl);
            Class<?> state = Class.forName("org.apache.logging.log4j.core.LifeCycle$State", true, cl);
            Object started = state.getField("STARTED").get(null);
            InvocationHandler h = (self, m, a) -> {
                switch (m.getName()) {
                    case "append" -> take(a[0]);
                    case "getName" -> { return "Zouplin"; }
                    case "getState" -> { return started; }
                    case "isStarted", "ignoreExceptions" -> { return true; }
                    case "equals" -> { return self == a[0]; }
                    case "hashCode" -> { return System.identityHashCode(self); }
                    case "toString" -> { return "Zouplin"; }
                    default -> { }
                }
                return m.getReturnType() == boolean.class ? (Object) false : null;
            };
            appender = Proxy.newProxyInstance(cl, new Class<?>[] { type }, h);
            root = Class.forName("org.apache.logging.log4j.LogManager", true, cl).getMethod("getRootLogger").invoke(null);
            root.getClass().getMethod("addAppender", type).invoke(root, appender);
            return true;
        } catch (ReflectiveOperationException | LinkageError e) {
            return false;
        }
    }

    void close() {
        if (root == null) return;
        try {
            root.getClass().getMethod("removeAppender", type).invoke(root, appender);
        } catch (ReflectiveOperationException ignored) {
            // le serveur s'arrête
        }
    }

    private void take(Object event) {
        try {
            Object msg = call(event, "getMessage");
            String level = String.valueOf(call(event, "getLevel"));
            String text = String.valueOf(call(msg, "getFormattedMessage"));
            for (String l : text.split("\\R")) add(level, l);
        } catch (ReflectiveOperationException | RuntimeException ignored) {
            // une ligne perdue ne doit jamais gêner le serveur
        }
    }

    private static Object call(Object o, String name) throws ReflectiveOperationException {
        for (Class<?> c = o.getClass(); c != null; c = c.getSuperclass()) {
            for (Class<?> i : c.getInterfaces()) {
                try {
                    Method m = i.getMethod(name);
                    return m.invoke(o);
                } catch (NoSuchMethodException ignored) {
                    // interface suivante
                }
            }
        }
        return o.getClass().getMethod(name).invoke(o);
    }

    void add(String level, String text) {
        String t = IP.matcher(COLORS.matcher(text).replaceAll("")).replaceAll("[adresse masquée]");
        if (t.isBlank()) return;
        String l = level.equals("WARN") ? "WARN" : level.equals("ERROR") || level.equals("FATAL") ? "ERROR" : "INFO";
        lines.add(Json.obj("level", l, "text", t.length() > 500 ? t.substring(0, 500) : t));
        if (size.incrementAndGet() > 400 && lines.poll() != null) size.decrementAndGet();
    }

    List<Map<String, Object>> take() {
        List<Map<String, Object>> out = new ArrayList<>();
        Map<String, Object> l;
        while (out.size() < 100 && (l = lines.poll()) != null) {
            size.decrementAndGet();
            out.add(l);
        }
        return out;
    }
}

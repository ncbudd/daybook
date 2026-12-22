package org.ncbudd.daybook.util;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.List;

import okhttp3.Dns;
import okhttp3.HttpUrl;

/**
 * Whether a server is on the local network, which an app may reach from
 * Android 17 on only when the user allows it (ACCESS_LOCAL_NETWORK).
 */
public final class LocalNetwork {
    private LocalNetwork() {}

    /**
     * True for a server on the local network: by its address, or by a name that only exists there.
     * Any other name is looked up. Not this device itself (loopback), nor the shared addresses
     * (100.64.0.0/10) of a VPN like Tailscale, which the system leaves open. A name that cannot be
     * looked up is no reason to ask: the request says what is wrong.
     */
    public static boolean has(HttpUrl url, Dns dns) {
        String host = url.host();
        InetAddress literal = CleartextPassword.literal(host);
        if (literal != null) return isLocal(literal);
        if (host.equals("localhost") || host.endsWith(".localhost")) return false;
        if (CleartextPassword.isLocalName(host)) return true;
        List<InetAddress> found;
        try {
            found = dns.lookup(host);
        } catch (UnknownHostException e) {
            return false;
        }
        for (InetAddress address : found) if (isLocal(address)) return true;
        return false;
    }

    private static boolean isLocal(InetAddress address) {
        if (address.isLoopbackAddress() || address.isAnyLocalAddress()) return false;
        byte[] b = address.getAddress();
        boolean shared = b.length == 4 && (b[0] & 0xff) == 100;
        return !shared && CleartextPassword.isPrivate(address);
    }
}

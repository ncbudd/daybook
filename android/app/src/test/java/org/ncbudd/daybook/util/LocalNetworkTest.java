package org.ncbudd.daybook.util;

import static org.junit.Assert.assertEquals;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Collections;

import okhttp3.Dns;
import okhttp3.HttpUrl;
import org.junit.Test;

public class LocalNetworkTest {
    private static final Dns NONE = host -> {
        throw new UnknownHostException(host);
    };

    private static Dns at(String address) {
        return host -> Collections.singletonList(InetAddress.getByName(address));
    }

    private static boolean has(String url, Dns dns) {
        return LocalNetwork.has(HttpUrl.get(url), dns);
    }

    @Test
    public void an_address_on_the_local_network_is() {
        for (String host : new String[] {"10.0.0.4", "172.16.3.1", "192.168.1.20", "169.254.7.7", "[fd00::1]", "[fe80::1]"}) {
            assertEquals(host, true, has("https://" + host + ":5232/", NONE));
        }
    }

    @Test
    public void the_internet_this_device_and_a_vpn_are_not() {
        for (String host : new String[] {"8.8.8.8", "172.32.0.1", "127.0.0.1", "[::1]", "[2606:4700::1]", "100.100.1.2", "localhost", "dav.localhost"}) {
            assertEquals(host, false, has("https://" + host + "/", at("192.168.1.20")));
        }
    }

    @Test
    public void a_name_counts_by_what_it_is_or_where_it_leads() {
        assertEquals(true, has("http://nas:5232/", NONE));
        assertEquals(true, has("http://nas.local/", NONE));
        assertEquals(true, has("https://dav.example.org/", at("192.168.1.20")));
        assertEquals(false, has("https://dav.example.org/", at("93.184.216.34")));
        assertEquals(false, has("https://dav.example.org/", at("100.100.1.2")));
        assertEquals(false, has("https://dav.example.org/", NONE));
    }
}

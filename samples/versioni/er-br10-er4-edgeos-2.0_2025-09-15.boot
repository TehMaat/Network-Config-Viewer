firewall {
    all-ping enable
    broadcast-ping disable
    group {
        address-group SRV_DMZ {
            address 10.31.30.10
            address 10.31.30.20
            description "Server della DMZ"
        }
        address-group VECCHI_SERVER {
            address 10.31.30.99
            description "Server dismessi"
        }
        network-group RETI_PRIVATE {
            description "Reti private"
            network 10.0.0.0/8
            network 172.16.0.0/12
            network 192.168.0.0/16
        }
        network-group RETI_SEDE {
            network 10.10.0.0/16
        }
        network-group UFFICI_BR10 {
            network 10.31.10.0/24
        }
        port-group WEB_PORTS {
            port 80
            port 443
        }
    }
    ip-src-route disable
    log-martians enable
    name DMZ_IN {
        default-action accept
        description "Dalla DMZ"
        rule 10 {
            action drop
            description "La DMZ non apre connessioni verso gli uffici"
            destination {
                group {
                    network-group UFFICI_BR10
                }
            }
            log enable
        }
    }
    name GUEST_IN {
        default-action accept
        description "Dagli ospiti"
        rule 10 {
            action accept
            description Risposte
            state {
                established enable
                related enable
            }
        }
        rule 20 {
            action drop
            description "Ospiti solo verso Internet"
            destination {
                address 10.0.0.0/8
            }
            log enable
        }
        rule 30 {
            action accept
            description "Prova SSH"
            destination {
                port 22
            }
            disable
            protocol tcp
        }
    }
    name GUEST_LOCAL {
        default-action drop
        description "Dagli ospiti verso il router"
        rule 10 {
            action accept
            description DNS
            destination {
                port 53
            }
            protocol tcp_udp
        }
        rule 20 {
            action accept
            description DHCP
            destination {
                port 67
            }
            protocol udp
        }
    }
    name LAN_IN {
        default-action accept
        description "Dagli uffici"
        rule 10 {
            action accept
            description "Uffici verso il web della DMZ"
            destination {
                address 10.31.30.10
                group {
                    port-group WEB_PORTS
                }
            }
            log enable
            protocol tcp
        }
        rule 30 {
            action drop
            description "Uffici non verso gli ospiti"
            destination {
                address 10.31.20.0/24
            }
            log enable
        }
    }
    name VPN_IN {
        default-action drop
        description "Dalla sede, nel tunnel"
        rule 10 {
            action accept
            description Risposte
            state {
                established enable
                related enable
            }
        }
        rule 20 {
            action accept
            description "Sede verso gli uffici"
            destination {
                group {
                    network-group UFFICI_BR10
                }
            }
            log enable
            source {
                group {
                    network-group RETI_SEDE
                }
            }
        }
        rule 30 {
            action accept
            description "Ping dalla sede"
            icmp {
                type-name echo-request
            }
            log enable
            protocol icmp
            source {
                group {
                    network-group RETI_SEDE
                }
            }
        }
    }
    name WAN_IN {
        default-action drop
        description "Da Internet verso le reti interne"
        rule 10 {
            action accept
            description Risposte
            state {
                established enable
                related enable
            }
        }
        rule 20 {
            action drop
            description "Pacchetti non validi"
            state {
                invalid enable
            }
        }
        rule 30 {
            action accept
            description "Web della DMZ"
            destination {
                group {
                    address-group SRV_DMZ
                    port-group WEB_PORTS
                }
            }
            log enable
            protocol tcp
        }
    }
    name WAN_LOCAL {
        default-action drop
        description "Da Internet verso il router"
        rule 10 {
            action accept
            description Risposte
            state {
                established enable
                related enable
            }
        }
        rule 20 {
            action drop
            description "Pacchetti non validi"
            state {
                invalid enable
            }
        }
        rule 30 {
            action accept
            description "IKE dalla sede"
            destination {
                port 500,4500
            }
            protocol udp
            source {
                address 203.0.113.2
            }
        }
        rule 40 {
            action accept
            description "ESP dalla sede"
            protocol esp
            source {
                address 203.0.113.2
            }
        }
    }
    receive-redirects disable
    send-redirects enable
    source-validation disable
    syn-cookies enable
}
interfaces {
    ethernet eth0 {
        address 192.0.2.146/29
        description Internet
        duplex auto
        firewall {
            in {
                name WAN_IN
            }
            local {
                name WAN_LOCAL
            }
        }
        speed auto
    }
    ethernet eth1 {
        address 10.31.30.1/24
        description DMZ
        duplex auto
        firewall {
            in {
                name DMZ_IN
            }
        }
        speed auto
    }
    ethernet eth2 {
        description "Uffici, switch di piano"
        duplex auto
        speed auto
    }
    ethernet eth3 {
        description "Uffici, stampanti"
        duplex auto
        speed auto
    }
    loopback lo {
    }
    switch switch0 {
        address 10.31.10.1/24
        description Uffici
        firewall {
            in {
                name LAN_IN
            }
        }
        mtu 1500
        switch-port {
            interface eth2 {
            }
            interface eth3 {
            }
            vlan-aware disable
        }
        vif 20 {
            address 10.31.20.1/24
            description Ospiti
            firewall {
                in {
                    name GUEST_IN
                }
                local {
                    name GUEST_LOCAL
                }
            }
            mtu 1500
        }
    }
    vti vti0 {
        address 169.254.10.2/30
        description "VPN verso la sede"
        firewall {
            in {
                name VPN_IN
            }
        }
        mtu 1436
    }
}
port-forward {
    auto-firewall enable
    hairpin-nat enable
    lan-interface switch0
    rule 1 {
        description "Web della DMZ su 8443"
        forward-to {
            address 10.31.30.10
            port 443
        }
        original-port 8443
        protocol tcp
    }
    wan-interface eth0
}
protocols {
    static {
        interface-route 10.10.0.0/16 {
            next-hop-interface vti0 {
                description "Sede, nel tunnel"
            }
        }
        route 0.0.0.0/0 {
            next-hop 192.0.2.145 {
                description Internet
            }
        }
    }
}
service {
    dhcp-server {
        disabled false
        shared-network-name OSPITI {
            authoritative enable
            subnet 10.31.20.0/24 {
                default-router 10.31.20.1
                dns-server 10.31.20.1
                lease 86400
                start 10.31.20.100 {
                    stop 10.31.20.199
                }
            }
        }
    }
    dns {
        forwarding {
            cache-size 150
            listen-on switch0.20
        }
    }
    gui {
        http-port 80
        https-port 443
        listen-address 10.31.10.1
        older-ciphers disable
    }
    lldp {
        interface all {
        }
    }
    nat {
        rule 5010 {
            description "Uffici, ospiti e DMZ verso Internet"
            log disable
            outbound-interface eth0
            protocol all
            source {
                address 10.31.0.0/16
            }
            type masquerade
        }
    }
    snmp {
        community esempio-sola-lettura {
            authorization ro
        }
        location "Filiale 10"
    }
    ssh {
        port 22
        protocol-version v2
    }
    ubnt-discover disable
    unms disable
}
system {
    analytics-handler {
        send-analytics-report false
    }
    crash-handler {
        send-crash-report false
    }
    domain-name br10.example.org
    host-name ER-BR10
    login {
        user admin {
            authentication {
                encrypted-password "$6$ESEMPIO$SintetIcoNonRealeHashDiEsempio0000000000000000000000000000000000000000000"
            }
            level admin
        }
    }
    name-server 10.31.10.1
    ntp {
        server 0.ubnt.pool.ntp.org {
        }
    }
    offload {
        hwnat disable
        ipv4 {
            forwarding enable
            vlan enable
        }
    }
    syslog {
        global {
            facility {
                all {
                    level notice
                }
            }
        }
    }
    time-zone Europe/Rome
}
vpn {
    ipsec {
        auto-firewall-nat-exclude disable
        esp-group ESP-SEDE {
            compression disable
            lifetime 3600
            mode tunnel
            pfs dh-group14
            proposal 1 {
                encryption aes256
                hash sha256
            }
        }
        ike-group IKE-SEDE {
            dead-peer-detection {
                action restart
                interval 30
                timeout 120
            }
            ikev2-reauth no
            key-exchange ikev2
            lifetime 28800
            proposal 1 {
                dh-group 14
                encryption aes256
                hash sha256
            }
        }
        ipsec-interfaces {
            interface eth0
        }
        nat-traversal enable
        site-to-site {
            peer 203.0.113.2 {
                authentication {
                    mode pre-shared-secret
                    pre-shared-secret ESEMPIO-SINTETICO-NON-REALE-er-br10
                }
                connection-type initiate
                description VPN-SEDE
                ike-group IKE-SEDE
                ikev2-reauth inherit
                local-address 192.0.2.146
                vti bind {
                    vti0
                }
                vti esp-group {
                    ESP-SEDE
                }
            }
        }
    }
}
/* Warning: Do not remove the following line. */
/* === vyatta-config-version: "config-management@1:conntrack@1:cron@1:dhcp-relay@1:dhcp-server@4:firewall@5:ipsec@5:nat@3:qos@1:quagga@2:suspend@1:system@5:ubnt-l2tp@1:ubnt-pptp@1:ubnt-udapi-server@1:ubnt-unms@2:ubnt-util@1:vrrp@1:vyatta-netflow@1:webgui@1:webproxy@1:zone-policy@1" === */
/* Release version: v2.0.9-hotfix.6.5574651.221230.1015 */

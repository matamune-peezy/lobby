// Chromium can bind an ICE socket to any interface before SDP filtering.
// Restrict binds in these test browser processes to loopback as well.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <netinet/in.h>
#include <sys/socket.h>

int bind(int fd, const struct sockaddr *addr, socklen_t len) {
    int (*real_bind)(int, const struct sockaddr *, socklen_t) = dlsym(RTLD_NEXT, "bind");
    if (addr && addr->sa_family == AF_INET && len >= sizeof(struct sockaddr_in)) {
        struct sockaddr_in a = *(const struct sockaddr_in *)addr;
        if (!a.sin_addr.s_addr) a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (a.sin_addr.s_addr != htonl(INADDR_LOOPBACK)) {
            errno = EADDRNOTAVAIL;
            return -1;
        }
        return real_bind(fd, (void *)&a, sizeof(a));
    }
    if (addr && addr->sa_family == AF_INET6 && len >= sizeof(struct sockaddr_in6)) {
        struct sockaddr_in6 a = *(const struct sockaddr_in6 *)addr;
        if (IN6_IS_ADDR_UNSPECIFIED(&a.sin6_addr)) a.sin6_addr = in6addr_loopback;
        if (!IN6_IS_ADDR_LOOPBACK(&a.sin6_addr)) {
            errno = EADDRNOTAVAIL;
            return -1;
        }
        return real_bind(fd, (void *)&a, sizeof(a));
    }
    return real_bind(fd, addr, len);
}

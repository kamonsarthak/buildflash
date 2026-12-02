/* Linux portable launcher. The JS CLI, Node and npm follow the ELF as a gzip stream. */
#define _XOPEN_SOURCE 700
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#include <zlib.h>

static void die(const char *reason) { fprintf(stderr,"bflash: %s (%s)\n",reason,strerror(errno)); exit(1); }
static void combine(char *out, const char *base, const char *name) {
    if (snprintf(out, PATH_MAX, "%s/%s", base, name) >= PATH_MAX) die("cache path too long");
}
static void directories(const char *name) {
    char path[PATH_MAX];
    if (strlen(name)>=sizeof(path)) die("cache path too long");
    strcpy(path,name);
    for (char *p=path+1;;p++) {
        if (*p!='/' && *p!='\0') continue;
        char old=*p; *p=0;
        if (mkdir(path,0700)<0 && errno!=EEXIST) die("cannot create cache directory");
        *p=old;
        if (!old) break;
    }
}
static void exact(gzFile z, void *dst, unsigned count) {
    unsigned char *p=dst;
    while (count) {
        int n=gzread(z,p,count);
        if (n<=0) die("incomplete embedded runtime");
        count-=(unsigned)n; p+=n;
    }
}
static int remove_entry(const char *file,const struct stat *st,int type,struct FTW *ctx) {
    (void)st;(void)type;(void)ctx;return remove(file);
}
static void unpack(const char *base, const char *dest) {
    int fd=open("/proc/self/exe",O_RDONLY);
    if (fd<0 || lseek(fd,-8,SEEK_END)<0) die("cannot read launcher");
    unsigned char footer[8];
    if (read(fd,footer,8)!=8) die("missing payload offset");
    uint64_t offset=0;
    for (size_t i=0;i<8;i++) offset=(offset<<8)|footer[i];
    if (lseek(fd,(off_t)offset,SEEK_SET)<0) die("invalid payload offset");
    gzFile z=gzdopen(fd,"rb");
    if (!z) die("cannot read compressed runtime");
    char stage[PATH_MAX];combine(stage,base,".stage-XXXXXX");
    if (!mkdtemp(stage)) die("cannot stage embedded runtime");
    while (1) {
        uint32_t header[3];exact(z,header,sizeof header);
        unsigned length=ntohl(header[0]),mode=ntohl(header[1]),remaining=ntohl(header[2]);
        if (!length) break;
        if (length>=PATH_MAX-1) die("invalid payload path");
        char name[PATH_MAX],target[PATH_MAX],parent[PATH_MAX];
        exact(z,name,length);name[length]=0;
        if (name[0]=='/' || strstr(name,"../")) die("invalid payload path");
        combine(target,stage,name);strcpy(parent,target);*strrchr(parent,'/')=0;directories(parent);
        FILE *out=fopen(target,"wb");
        if (!out) die("cannot write private runtime");
        unsigned char buf[65536];
        while (remaining) {
            unsigned size=remaining>sizeof(buf)?sizeof(buf):remaining;
            exact(z,buf,size);
            if (fwrite(buf,1,size,out)!=size) die("cannot write private runtime");
            remaining-=size;
        }
        if (fclose(out) || chmod(target,mode&0700)) die("cannot finish private runtime");
    }
    unsigned char extra;
    if (gzread(z,&extra,1)!=0 || gzclose(z)!=Z_OK) die("damaged embedded runtime");
    if (rename(stage,dest)<0) {
        if (errno!=ENOTEMPTY && errno!=EEXIST) die("cannot publish private runtime");
        nftw(stage,remove_entry,16,FTW_DEPTH|FTW_PHYS);
    }
}
int main(int argc,char **argv) {
    umask(0077);
    const char *custom=getenv("BUILDFLASH_HOME"),*user=getenv("HOME");
    char cache[PATH_MAX],base[PATH_MAX],dest[PATH_MAX],node[PATH_MAX],cli[PATH_MAX];
    if (custom && *custom) {
        if (strlen(custom)>=sizeof(cache)) die("cache path too long");
        strcpy(cache,custom);
    } else {if (!user || !*user) die("no user home directory");combine(cache,user,".buildflash");}
    combine(base,cache,"launcher");directories(base);
    char resolved[PATH_MAX];if (!realpath(base,resolved)) die("cannot resolve cache");
    combine(dest,resolved,BUILD_ID);combine(node,dest,"bin/node");combine(cli,dest,"app/bin/bflash.js");
    if (access(node,X_OK)<0) unpack(resolved,dest);
    char **child=calloc((size_t)argc+2,sizeof(char*));
    if (!child) die("out of memory");
    child[0]=node;child[1]=cli;
    for(int i=1;i<argc;i++)child[i+1]=argv[i];
    execv(node,child);die("cannot start embedded Node runtime");
    return 1;
}

// Keep-alive HTTP/1.1 load generator: load PORT CONNS SECONDS REQUEST_FILE [PIPELINE]
// Prints: requests errors seconds
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/tcp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#define BUF 16384
typedef struct { int fd; int len; int got; char buf[BUF + 1]; } conn;
static double now(void){struct timespec t;clock_gettime(CLOCK_MONOTONIC,&t);return t.tv_sec+t.tv_nsec/1e9;}
int main(int c, char **v){
  int port=atoi(v[1]), n=atoi(v[2]); double secs=atof(v[3]);
  static char req[65536]; FILE*f=fopen(v[4],"rb"); int one_len=fread(req,1,sizeof req,f); fclose(f);
  int depth=c>5?atoi(v[5]):1, rl=one_len*depth; for(int i=1;i<depth;i++)memcpy(req+i*one_len,req,one_len);
  int ep=epoll_create1(0); conn*cs=calloc(n,sizeof(conn));
  struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(port)}; inet_pton(AF_INET,"127.0.0.1",&a.sin_addr);
  for(int i=0;i<n;i++){int fd=socket(AF_INET,SOCK_STREAM,0);
    if(connect(fd,(void*)&a,sizeof a)){perror("connect");return 1;}
    int one=1;setsockopt(fd,IPPROTO_TCP,TCP_NODELAY,&one,sizeof one);fcntl(fd,F_SETFL,O_NONBLOCK);
    cs[i].fd=fd;struct epoll_event e={.events=EPOLLIN,.data.ptr=&cs[i]};epoll_ctl(ep,EPOLL_CTL_ADD,fd,&e);
    if(write(fd,req,rl)!=rl)return 1;}
  long ok=0,bad=0;double t0=now(),t1;struct epoll_event ev[256];
  while((t1=now())-t0<secs){int k=epoll_wait(ep,ev,256,100);
    for(int i=0;i<k;i++){conn*x=ev[i].data.ptr;int r=read(x->fd,x->buf+x->len,BUF-x->len);
      if(r<=0){if(r<0&&errno==EAGAIN)continue;fprintf(stderr,"closed\n");return 2;}
      x->len+=r;x->buf[x->len]=0;char*p=x->buf,*end=x->buf+x->len;
      for(;;){char*h=strstr(p,"\r\n\r\n");if(!h)break;
        char*cl=strcasestr(p,"content-length:");int body=cl&&cl<h?atoi(cl+15):0;
        if(end-h<4+body)break;
        if(memcmp(p+9,"200",3)==0)ok++;else bad++;
        x->got++;p=h+4+body;}
      x->len=end-p;memmove(x->buf,p,x->len);
      if(x->got==depth){x->got=0;if(write(x->fd,req,rl)!=rl)return 3;}}}
  printf("%ld %ld %.4f\n",ok,bad,t1-t0);return 0;}

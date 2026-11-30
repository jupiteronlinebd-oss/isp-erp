"""Two synthetic PAP subscribers on one private QEMU Ethernet hub; local syslog goes to its own journal."""
import json
from pathlib import Path
import socket
import struct
import sys
import time

DISC, DATA = 0x8863, 0x8864
LCP, PAP, IPCP = 0xc021, 0xc023, 0x8021
def u16(n):
    return struct.pack("!H",n)
def tag(kind,value):
    return u16(kind)+u16(len(value))+value
def fields(data):
    while len(data)>=4:
        kind,size=struct.unpack("!HH",data[:4])
        if len(data)<4+size:return
        yield kind,data[4:4+size]
        data=data[4+size:]
def frame(mac,peer,ether,code,session,body):
    return peer+mac+u16(ether)+bytes([0x11,code])+u16(session)+u16(len(body))+body
def control(proto,code,ident,body):
    return u16(proto)+bytes([code,ident])+u16(len(body)+4)+body

class Subscriber:
    def __init__(self,n,password):
        self.mac=bytes([2,83,1,0,0,n])
        self.password=password
        self.user=("lab-sub"+str(n)).encode()
        self.restart()
    def restart(self):
        self.ac=b'\xff'*6
        self.session=0
        self.lcp_ack=self.peer_ack=False
        self.state="discover"
        self.ip=b'\0'*4
    def discover(self):
        return frame(self.mac,b'\xff'*6,DISC,9,0,tag(0x101,b'lab-pppoe')+tag(0x103,self.mac))
    def data(self,proto,code,ident,body=b''):
        return frame(self.mac,self.ac,DATA,0,self.session,control(proto,code,ident,body))
    def tick(self):
        if self.state=="discover":return [self.discover()]
        if self.state=="lcp" and not self.lcp_ack:return [self.data(LCP,1,1)]
        if self.state=="pap":return [self.data(PAP,1,2,bytes([len(self.user)])+self.user+bytes([len(self.password)])+self.password)]
        if self.state=="ipcp":return [self.data(IPCP,1,3,b'\x03\x06'+self.ip)]
        return []
    def receive(self,p):
        if len(p)<20 or p[:6]!=self.mac or p[14]!=0x11:return []
        eth,=struct.unpack('!H',p[12:14]); code=p[15]
        sid,size=struct.unpack('!HH',p[16:20]); body=p[20:20+size]
        if len(body)!=size:return []
        if eth==DISC:
            if code==7 and self.state=="discover":
                tags=dict(fields(body))
                if tags.get(0x103)!=self.mac:return []
                self.ac=p[6:12]
                opts=b''.join(tag(k,v) for k,v in tags.items() if k in (0x101,0x103,0x104,0x110))
                return [frame(self.mac,self.ac,DISC,0x19,0,opts)]
            if p[6:12]!=self.ac:return []
            if code==0x65 and sid and not self.session:
                self.session=sid;self.state="lcp";return self.tick()
            if code==0xa7 and sid==self.session:self.restart()
            return []
        if eth!=DATA or not sid or sid!=self.session or p[6:12]!=self.ac or len(body)<6:return []
        proto,op,ident,length=struct.unpack("!HBBH",body[:6])
        value=body[6:2+length]
        out=[]
        if proto==LCP and op==1:
            # Support PAP, MRU and magic; reject compression or alternate authentication.
            reject=b'';i=0
            while i<len(value):
                item=value[i:i+2]
                if len(item)<2 or item[1]<2 or i+item[1]>len(value):return []
                option=value[i:i+item[1]]
                if item[0] not in (1,5) and option!=b'\x03\x04\xc0\x23':reject+=option
                i+=len(option)
            self.peer_ack=not reject
            out.append(self.data(LCP,4 if reject else 2,ident,reject or value))
        elif proto==LCP and op==2 and ident==1:self.lcp_ack=True
        elif proto==LCP and op==9:out.append(self.data(LCP,10,ident,b'\0'*4+value[4:]))
        elif proto==LCP and op==5:
            out.append(self.data(LCP,6,ident,value));self.restart()
        elif proto==PAP and op==2 and self.state=="pap":
            self.state="ipcp";out+=self.tick()
        elif proto==PAP and op==3:raise RuntimeError("Synthetic subscriber authentication rejected")
        elif proto==IPCP and op==1:out.append(self.data(IPCP,2,ident,value))
        elif proto==IPCP and op==3 and self.state=="ipcp" and len(value)==6 and value[:2]==b'\x03\x06':
            self.ip=value[2:];out+=self.tick()
        elif proto==IPCP and op==2 and self.state=="ipcp" and value==b'\x03\x06'+self.ip:
            self.state="up";print(self.user.decode(),"IPCP up",flush=True)
        if self.state=="lcp" and self.lcp_ack and self.peer_ack:
            self.state="pap";out+=self.tick()
        return out

def subscribers():
    passwd=json.loads(Path('/var/lib/mikrotik-chr/guest/subscribers.json').read_text())['password'].encode()
    peers=[Subscriber(i,passwd) for i in (1,2)]
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as stream:
        stream.connect('/run/mikrotik-chr/ether2.sock');stream.settimeout(1)
        pending=b'';due=0
        def send(frames):
            for f in frames:stream.sendall(struct.pack('!I',len(f))+f)
        while True:
            if time.monotonic()>=due:
                for p in peers:send(p.tick())
                due=time.monotonic()+4
            try:chunk=stream.recv(65536)
            except TimeoutError:continue
            if not chunk:return
            pending+=chunk
            while len(pending)>=4:
                size=int.from_bytes(pending[:4],"big")
                if not 14<=size<=65535:raise ValueError("Bad Ethernet frame size")
                if len(pending)<4+size:break
                packet,pending=pending[4:4+size],pending[4+size:]
                for p in peers:send(p.receive(packet))

def syslog():
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
        sock.bind(("127.0.0.1",15514))
        while True:
            data,_=sock.recvfrom(4096)
            print(json.dumps(data.decode(errors="replace")),flush=True)

if __name__=="__main__":
    {"subscribers":subscribers,"syslog":syslog}[sys.argv[1]]()

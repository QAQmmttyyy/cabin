// An SSH peer for OpenSSH ProxyCommand. No listening port, shell, command
// execution or host credentials. The selected image pair belongs to this
// connection for its entire lifetime, including any multiplexed sessions.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

type pipe struct{ net.Conn }

func (pipe) Read(b []byte) (int, error)  { return os.Stdin.Read(b) }
func (pipe) Write(b []byte) (int, error) { return os.Stdout.Write(b) }
func (pipe) Close() error                { return os.Stdin.Close() }
func (pipe) LocalAddr() net.Addr         { return &net.UnixAddr{Name: "guest"} }
func (pipe) RemoteAddr() net.Addr        { return &net.UnixAddr{Name: "client"} }

func main() {
	time.AfterFunc(60*time.Second, func() { os.Exit(124) })
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		panic(err)
	}
	// An optional test-only seed keeps a peer's identity across connections.
	if seed, readErr := os.ReadFile(os.Args[1] + ".seed"); readErr == nil {
		key = ed25519.NewKeyFromSeed(seed)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		panic(err)
	}
	config := &ssh.ServerConfig{NoClientAuth: true}
	config.AddHostKey(signer)
	_, channels, requests, err := ssh.NewServerConn(pipe{}, config)
	if err != nil {
		panic(err)
	}
	go ssh.DiscardRequests(requests)
	for ch := range channels {
		if ch.ChannelType() != "session" {
			ch.Reject(ssh.UnknownChannelType, "session only")
			continue
		}
		stream, reqs, err := ch.Accept()
		if err != nil {
			return
		}
		for req := range reqs {
			var cmd struct{ Command string }
			if req.Type != "exec" || ssh.Unmarshal(req.Payload, &cmd) != nil {
				req.Reply(false, nil)
				continue
			}
			ext := "png"
			if strings.Contains(cmd.Command, "-t jpg") {
				ext = "jpg"
			}
			img, err := os.ReadFile(os.Args[1] + "." + ext)
			if err != nil {
				panic(err)
			}
			req.Reply(true, nil)
			fmt.Fprintln(stream, base64.StdEncoding.EncodeToString(img))
			stream.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
			break
		}
		stream.Close()
	}
}

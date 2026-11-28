          // Send literals as a hostname so DNS resolution happens at the proxy,
          // never on the machine running the gateway.
          const hostname = Buffer.from(host, 'utf8')
          if (hostname.length > 255) throw new Error('SOCKS5 host name too long')
          address = Buffer.concat([Buffer.from([0x03, hostname.length]), hostname])
        }
        const portBytes = Buffer.alloc(2)
        portBytes.writeUInt16BE(port)
        socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), address, portBytes]))
        const reply = await queue.readExactly(4)
        if (reply[0] !== 0x05 || reply[1] !== 0x00) throw new Error(`SOCKS5 connect failed (${reply[1]})`)
        const atyp = reply[3]
        const length = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : atyp === 0x03 ? (await queue.readExactly(1))[0] : -1
        if (length < 0) throw new Error('invalid SOCKS5 reply')
        await queue.readExactly(length + 2)
        const leftover = queue.take(queue.length)
        queue.detach()
        finished = true
        clearTimeout(timer)
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve(new SocketDuplex(socket, leftover))
      } catch (error) {
        fail(error)
      }
    })
  })
}

async function requestBody(init) {
  const body = init.body
  if (body == null) return Buffer.alloc(0)
  if (Buffer.isBuffer(body)) return body

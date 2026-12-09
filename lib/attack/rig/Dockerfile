FROM node:22-alpine
RUN apk add --no-cache openssl
WORKDIR /aigis
# The rig's own certificate authority and a server certificate for the name "rig".
# The authority's key is deleted right after signing; only the public certificate
# is ever copied out of this image.
RUN mkdir /aigis-tls && cd /aigis-tls \
 && openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -days 3650 -subj "/CN=aigis-attack-ca" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
 && openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=rig" \
 && printf "subjectAltName=DNS:rig\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n" > ext.cnf \
 && openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out server.pem -days 3650 -extfile ext.cnf \
 && rm ca.key server.csr ext.cnf ca.srl
COPY *.js ./
CMD ["node", "/aigis/server.js"]

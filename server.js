// server.js (Versão 6 - Com Desligamento Gracioso)

const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require("socket.io");
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const axios = require('axios');
const fs = require('fs');

// --- CONFIGURAÇÃO ---
const N8N_WEBHOOK_URL = 'https://gabrielsmaisdigital.app.n8n.cloud/webhook/Som';
const BASE_URL = 'https://samais.smaisinterno.com.br'; 
// --------------------

const SESSION_FOLDER_PATH = './.wwebjs_auth';
let connectedUserNumber = null;

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static('public'));

const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    }
});
client.initialize();

// ... (toda a parte do io.on('connection', ...) permanece a mesma)
io.on('connection', (socket) => {
    console.log('Frontend conectado.');
    const sendStatus = (status) => socket.emit('status_update', status);
    client.getState().then((state) => sendStatus(state || 'Desconectado'));

    client.on('qr', (qr) => {
        console.log('QR Code recebido, gerando imagem...');
        qrcode.toDataURL(qr, (err, url) => {
            if (err) return console.error('Erro ao gerar QR Code', err);
            socket.emit('qr_code', url);
            sendStatus('QR Code gerado. Aguardando leitura...');
        });
    });

    client.on('authenticated', () => {
        console.log('Autenticado com sucesso!');
        sendStatus('Autenticado com sucesso!');
    });

    client.on('ready', () => {
        console.log('Cliente do WhatsApp está pronto!');
        sendStatus('Conectado com sucesso!');
        socket.emit('connection_success');

        connectedUserNumber = client.info.wid._serialized.split('@')[0];
        console.log(`Cliente conectado como: ${connectedUserNumber}`);
    });

    client.on('auth_failure', (msg) => {
        console.error('FALHA NA AUTENTICAÇÃO!', msg);
        sendStatus('Falha na autenticação. Por favor, desconecte e gere um novo QR Code.');
    });

    client.on('disconnected', (reason) => {
        console.log('Cliente desconectado:', reason);
        connectedUserNumber = null;
        sendStatus('Desconectado. Tentando reconectar...');
    });

    socket.on('logout', () => {
        console.log('Recebido pedido de logout do frontend.');
        client.destroy().then(() => {
            if (fs.existsSync(SESSION_FOLDER_PATH)) {
                fs.rmdirSync(SESSION_FOLDER_PATH, { recursive: true, force: true });
                console.log('Pasta de sessão removida.');
            }
            connectedUserNumber = null;
            sendStatus('Desconectado. Recarregue a página para um novo QR Code.');
            console.log('Cliente desconectado. Reinicie o servidor para gerar um novo QR Code.');
            process.exit();
        }).catch(err => console.error('Erro ao desconectar:', err));
    });
});


client.on('message_create', async (message) => {
    if (message.hasMedia && message.type === 'ptt') {
        console.log(`Áudio recebido de: ${message.from}`);
        try {
            const media = await message.downloadMedia();
            
            const fileBuffer = Buffer.from(media.data, 'base64');
            const fileName = `${Date.now()}_${message.id.id}.ogg`;
            const filePath = path.join(__dirname, 'public', 'media', fileName);
            fs.writeFileSync(filePath, fileBuffer);
            console.log(`Áudio salvo em: ${filePath}`);

            const audioUrl = `${BASE_URL}/media/${fileName}`;

            const senderId = message.author || message.from;
            const senderNumber = senderId.split('@')[0];

            const payload = {
                chatId: message.from,
                senderName: message._data.notifyName,
                senderNumber: senderNumber,
                ownerNumber: connectedUserNumber,
                audioUrl: audioUrl,
                mimetype: media.mimetype
            };

            console.log(`Enviando URL ${audioUrl} para o n8n...`);
            await axios.post(N8N_WEBHOOK_URL, payload);
            console.log('URL enviada com sucesso!');

            setTimeout(() => {
                try {
                    fs.unlinkSync(filePath);
                    console.log(`Arquivo de áudio removido: ${fileName}`);
                } catch (err) {
                    console.error('Erro ao remover arquivo de áudio:', err);
                }
            }, 300000);

        } catch (error) {
            console.error('Falha ao processar ou enviar o áudio:', error);
        }
    }
});


const PORT = 3000;
server.listen(PORT, () => {
    console.log(`Servidor rodando em http://localhost:${PORT}`);
});

// NOVO: Bloco de Desligamento Gracioso (Graceful Shutdown)
// Este código "escuta" quando você pressiona Ctrl+C no terminal
process.on('SIGINT', async () => {
    console.log('\nRecebido sinal de desligamento (Ctrl+C). Fechando conexão do WhatsApp...');
    // Fecha a conexão do WhatsApp de forma limpa, o que também encerra o processo do navegador
    await client.destroy();
    console.log('Conexão fechada. Servidor desligado.');
    // Encerra o processo do Node.js
    process.exit(0);
});
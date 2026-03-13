const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);

const io = new Server(server, { cors: { origin: "*", methods: ["GET", "POST"] } });

const rooms = {};
const COLORS = ['red', 'black', 'blue', 'yellow'];
const TURN_DURATION = 30000; 

const generateDeck = () => {
  let deck = [];
  let id = 0;
  COLORS.forEach(color => {
    for (let val = 1; val <= 13; val++) {
      deck.push({ id: `t_${id++}`, color, value: val });
      deck.push({ id: `t_${id++}`, color, value: val });
    }
  });
  deck.push({ id: `t_${id++}`, color: 'false', value: 0 }); 
  deck.push({ id: `t_${id++}`, color: 'false', value: 0 }); 
  return deck.sort(() => Math.random() - 0.5);
};

const getOkeyTile = (indicator) => {
  if (!indicator || indicator.color === 'false') return null;
  const nextVal = indicator.value === 13 ? 1 : indicator.value + 1;
  return { color: indicator.color, value: nextVal };
};

const resolveTile = (t, okeyTile) => {
  if (t.color === 'false' && okeyTile) return { color: okeyTile.color, value: okeyTile.value, isJoker: false };
  if (okeyTile && t.color === okeyTile.color && t.value === okeyTile.value) return { color: t.color, value: t.value, isJoker: true };
  return { color: t.color, value: t.value, isJoker: false };
};

const isValidGroup = (rawGroup, okeyTile) => {
  if (rawGroup.length < 3) return false;
  const group = rawGroup.map(t => resolveTile(t, okeyTile));
  
  let normals = group.filter(t => !t.isJoker);
  let okeyCount = group.length - normals.length;

  if (normals.length <= 1) return true;

  if (normals.every(t => t.value === normals[0].value)) {
    const colors = new Set(normals.map(t => t.color));
    if (colors.size === normals.length && rawGroup.length <= 4) return true;
  }

  if (normals.every(t => t.color === normals[0].color)) {
    let vals = normals.map(t => t.value).sort((a, b) => a - b);
    if (vals[0] === 1 && vals[vals.length - 1] > 9) {
        vals.shift();
        vals.push(14);
        vals.sort((a,b) => a - b);
    }
    let neededOkeys = 0;
    for (let i = 1; i < vals.length; i++) {
        let diff = vals[i] - vals[i-1];
        if (diff <= 0) return false;
        neededOkeys += (diff - 1);
    }
    if (neededOkeys <= okeyCount) return true;
  }
  return false;
};

const calculateGroupSum = (rawGroup, okeyTile) => {
  return rawGroup.reduce((sum, t) => {
    if (t.color === 'false' && okeyTile) return sum + okeyTile.value;
    if (okeyTile && t.color === okeyTile.color && t.value === okeyTile.value) return sum;
    return sum + t.value;
  }, 0);
};

const changeTurn = (room) => {
  room.turnPhase = 'draw';
  room.turn = (room.turn + 1) % room.players.length;
  room.turnStartTime = Date.now();
};

const checkGameEnd = (room, currentPlayerId, roomCode) => {
  const myHand = room.hands[currentPlayerId];
  const tilesLeft = myHand.filter(t => t !== null).length;
  if (tilesLeft === 0) {
    room.status = 'finished';
    const isDoubleFinish = room.hasOpenedDouble && room.hasOpenedDouble[currentPlayerId];
    const penaltyMultiplier = isDoubleFinish ? 2 : 1;

    room.players.forEach(p => {
      if (p.id === currentPlayerId) {
        room.scores[p.id] = (room.scores[p.id] || 0) - (101 * penaltyMultiplier);
      } else {
        if (!room.hasOpened[p.id]) {
          room.scores[p.id] = (room.scores[p.id] || 0) + (202 * penaltyMultiplier);
        } else {
          room.scores[p.id] = (room.scores[p.id] || 0) + (calculateGroupSum(room.hands[p.id].filter(t => t !== null), room.okeyTile) * penaltyMultiplier);
        }
      }
    });
    io.to(roomCode).emit('roomUpdate', room);
    return true;
  }
  return false;
};

setInterval(() => {
  const now = Date.now();
  for (const roomCode in rooms) {
    const room = rooms[roomCode];
    if (room.status === 'playing') {
      if (now - room.turnStartTime >= TURN_DURATION) {
        const currentPlayerId = room.players[room.turn].id;
        let myHand = room.hands[currentPlayerId];

        if (room.turnPhase === 'draw') {
          const emptyIdx = myHand.findIndex(t => t === null);
          if (emptyIdx !== -1 && room.deck.length > 0) myHand[emptyIdx] = room.deck.pop();
          room.turnPhase = 'discard';
          room.turnStartTime = Date.now();
          io.to(roomCode).emit('roomUpdate', room);
        } else if (room.turnPhase === 'discard') {
          let discardIdx = -1;
          for (let i = myHand.length - 1; i >= 0; i--) {
            if (myHand[i] !== null) { discardIdx = i; break; }
          }
          if (discardIdx !== -1) {
            const tile = myHand[discardIdx];
            myHand[discardIdx] = null;
            if (!room.discards[currentPlayerId]) room.discards[currentPlayerId] = [];
            room.discards[currentPlayerId].push(tile);
          }
          if (!checkGameEnd(room, currentPlayerId, roomCode)) {
            changeTurn(room);
            io.to(roomCode).emit('roomUpdate', room);
          }
        }
      }
    }
  }
}, 1000);

io.on('connection', (socket) => {
  socket.on('joinRoom', ({ roomCode, userName }) => {
    if (!rooms[roomCode]) {
      rooms[roomCode] = { players: [], status: 'waiting', deck: [], hands: {}, discards: {}, playerTables: {}, turn: 0, turnPhase: 'draw', indicator: null, okeyTile: null, scores: {}, hasOpened: {}, turnStartTime: 0 };
    }
    const room = rooms[roomCode];
    if (room.status !== 'waiting' && room.status !== 'finished') return socket.emit('error', 'Oyun zaten başlamış.');
    if (room.players.length >= 4) return socket.emit('error', 'Oda dolu.');

    room.players.push({ id: socket.id, name: userName });
    room.scores[socket.id] = 0;
    socket.join(roomCode);
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('startGame', (roomCode) => {
    const room = rooms[roomCode];
    if (!room || room.players.length < 2) return;

    let deck = generateDeck();
    room.indicator = deck.pop();
    room.okeyTile = getOkeyTile(room.indicator);
    room.status = 'playing';
    room.turnPhase = 'discard'; 
    room.turnStartTime = Date.now();
    room.turn = 0;
    
    room.players.forEach((p, index) => {
      let count = index === 0 ? 22 : 21; 
      let rack = Array(30).fill(null);
      let initialTiles = deck.splice(0, count);
      initialTiles.forEach((t, i) => rack[i] = t);
      room.hands[p.id] = rack;
      room.discards[p.id] = [];
      room.playerTables[p.id] = [];
      room.hasOpened[p.id] = false;
    });
    
    room.deck = deck;
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('restartGame', (roomCode) => {
    const room = rooms[roomCode];
    if (!room) return;
    if(room.players[0].id !== socket.id) return socket.emit('error', 'Sadece oda kurucu yeni el başlatabilir.');

    let deck = generateDeck();
    room.indicator = deck.pop();
    room.okeyTile = getOkeyTile(room.indicator);
    room.status = 'playing';
    room.turnPhase = 'discard';
    room.turnStartTime = Date.now();
    room.turn = (room.turn + 1) % room.players.length; 

    room.players.forEach((p, index) => {
      let count = index === room.turn ? 22 : 21;
      let rack = Array(30).fill(null);
      let initialTiles = deck.splice(0, count);
      initialTiles.forEach((t, i) => rack[i] = t);
      room.hands[p.id] = rack;
      room.discards[p.id] = [];
      room.playerTables[p.id] = [];
      room.hasOpened[p.id] = false;
    });

    room.deck = deck;
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('drawFromDeck', (roomCode) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id || room.turnPhase !== 'draw') return socket.emit('error', 'Şu an taş çekemezsin!');
    let myHand = room.hands[socket.id];
    const emptyIdx = myHand.findIndex(t => t === null);
    if (emptyIdx === -1) return socket.emit('error', 'Istakada yer yok!');

    myHand[emptyIdx] = room.deck.pop();
    room.turnPhase = 'discard';
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('drawFromDiscard', ({ roomCode, targetId }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id || room.turnPhase !== 'draw') return socket.emit('error', 'Şu an taş çekemezsin!');
    if (!room.discards[targetId] || room.discards[targetId].length === 0) return;

    let myHand = room.hands[socket.id];
    const emptyIdx = myHand.findIndex(t => t === null);
    if (emptyIdx === -1) return socket.emit('error', 'Istakada yer yok!');

    myHand[emptyIdx] = room.discards[targetId].pop();
    room.turnPhase = 'discard';
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('moveTileOnRack', ({ roomCode, sourceIndex, targetIndex }) => {
    const room = rooms[roomCode];
    if (!room) return;
    let myHand = room.hands[socket.id];
    const temp = myHand[targetIndex];
    myHand[targetIndex] = myHand[sourceIndex];
    myHand[sourceIndex] = temp;
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('openToTable', ({ roomCode, openedGroup }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id) return socket.emit('error', 'Sıra sende değil!');
    if (!isValidGroup(openedGroup, room.okeyTile)) return socket.emit('error', 'Geçersiz per dizilimi!');

    let myHand = room.hands[socket.id];
    openedGroup.forEach(tile => {
      const idx = myHand.findIndex(t => t && t.id === tile.id);
      if (idx !== -1) myHand[idx] = null;
    });

    room.playerTables[socket.id].push(openedGroup);
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('openDouble', ({ roomCode, selectedTileIds }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id) return socket.emit('error', 'Sıra sende değil!');
    if (room.hasOpened[socket.id] && (!room.hasOpenedDouble || !room.hasOpenedDouble[socket.id])) {
      return socket.emit('error', 'Önce normal per açtın, artık çift açamazsın!');
    }
    let myHand = room.hands[socket.id];
    let selectedTiles = selectedTileIds.map(id => myHand.find(t => t && t.id === id)).filter(Boolean);
    if (selectedTiles.length % 2 !== 0) return socket.emit('error', 'Çift açmak için taşları ikişerli eşlemelisin!');
    selectedTiles.sort((a, b) => {
      if (a.color !== b.color) return a.color.localeCompare(b.color);
      return a.value - b.value;
    });
    let pairs = [];
    for (let i = 0; i < selectedTiles.length; i += 2) {
      let t1 = selectedTiles[i];
      let t2 = selectedTiles[i + 1];
      if (t1.color === t2.color && t1.value === t2.value) {
        pairs.push([t1, t2]);
      } else {
        return socket.emit('error', 'Seçtiğin taşlar geçerli çiftler (birebir aynı taş) oluşturmuyor!');
      }
    }

    if (!room.hasOpenedDouble) room.hasOpenedDouble = {};
    if (!room.hasOpenedDouble[socket.id] && pairs.length < 5) {
      return socket.emit('error', 'Masaya çift açabilmek için elinde en az 5 çift olmalı!');
    }
    selectedTileIds.forEach(id => {
      const idx = myHand.findIndex(t => t && t.id === id);
      if (idx !== -1) myHand[idx] = null;
    });

    room.hasOpenedDouble[socket.id] = true;
    room.hasOpened[socket.id] = true;

    pairs.forEach(pair => room.playerTables[socket.id].push(pair));
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('processTile', ({ roomCode, sourceIndex, targetPlayerId, groupIndex }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id) return socket.emit('error', 'Sıra sende değil!');
    if (!room.hasOpened[socket.id]) return socket.emit('error', 'Önce kendi barajını aşıp masaya elini açmalısın!');

    const tile = room.hands[socket.id][sourceIndex];
    if (!tile) return;

    const group = room.playerTables[targetPlayerId][groupIndex];
    if (!group) return;

    const testGroup = [...group, tile];
    if (!isValidGroup(testGroup, room.okeyTile)) {
      return socket.emit('error', 'Bu taş bu pere işlenemez! (Seri veya renk uyumsuz)');
    }

    room.hands[socket.id][sourceIndex] = null;
    room.playerTables[targetPlayerId][groupIndex] = testGroup;
    
    if (!checkGameEnd(room, socket.id, roomCode)) {
      io.to(roomCode).emit('roomUpdate', room);
    }
  });

  socket.on('takeBackGroup', ({ roomCode, groupIndex }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id) return socket.emit('error', 'Sıra sende değil!');
    if (room.hasOpened[socket.id]) return socket.emit('error', 'Elini onayladın, taşı geri alamazsın!');

    const group = room.playerTables[socket.id].splice(groupIndex, 1)[0];
    let myHand = room.hands[socket.id];
    
    group.forEach(tile => {
      const emptyIdx = myHand.findIndex(t => t === null);
      if (emptyIdx !== -1) myHand[emptyIdx] = tile;
    });

    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('discardTile', ({ roomCode, sourceIndex }) => {
    const room = rooms[roomCode];
    if (!room || room.players[room.turn].id !== socket.id) return socket.emit('error', 'Sıra sende değil!');
    if (room.turnPhase !== 'discard') return socket.emit('error', 'Önce taş çekmelisin!');

    const myTable = room.playerTables[socket.id];
    if (myTable.length > 0 && !room.hasOpened[socket.id]) {
      const totalSum = myTable.reduce((acc, group) => acc + calculateGroupSum(group, room.okeyTile), 0);
      if (totalSum < 101) {
        return socket.emit('error', `Açtığın taşların toplamı ${totalSum}. Masaya açabilmek için 101 olmalı!`);
      }
      room.hasOpened[socket.id] = true; 
    }

    let myHand = room.hands[socket.id];
    const tileToDiscard = myHand[sourceIndex];
    let isPenalty = false;
    Object.values(room.playerTables).forEach(allTables => {
        allTables.forEach(group => {
            if (isValidGroup([...group, tileToDiscard], room.okeyTile)) {
                isPenalty = true;
            }
        });
    });
    if (isPenalty && room.hasOpened[socket.id]) {
        room.scores[socket.id] = (room.scores[socket.id] || 0) + 101;
        socket.emit('error', 'İşlek taş attın! 101 ceza puanı eklendi.');
    }
  
    myHand[sourceIndex] = null;
    if (!room.discards[socket.id]) room.discards[socket.id] = [];
    room.discards[socket.id].push(tileToDiscard);

    if (!checkGameEnd(room, socket.id, roomCode)) {
      changeTurn(room);
      io.to(roomCode).emit('roomUpdate', room);
    }
  });

  socket.on('sortHand', (roomCode) => {
    const room = rooms[roomCode];
    if (!room) return;
    let tiles = room.hands[socket.id].filter(t => t !== null);
    const colorOrder = { red: 1, black: 2, blue: 3, yellow: 4, false: 5 };
    tiles.sort((a, b) => {
      if (colorOrder[a.color] !== colorOrder[b.color]) return colorOrder[a.color] - colorOrder[b.color];
      return a.value - b.value;
    });
    let newHand = Array(30).fill(null);
    tiles.forEach((t, i) => newHand[i] = t);
    room.hands[socket.id] = newHand;
    io.to(roomCode).emit('roomUpdate', room);
  });

  socket.on('disconnect', () => {
    for (const roomCode in rooms) {
      const room = rooms[roomCode];
      const playerIndex = room.players.findIndex(p => p.id === socket.id);
      if (playerIndex !== -1) {
        room.players.splice(playerIndex, 1);
        if (room.players.length === 0) delete rooms[roomCode];
        else io.to(roomCode).emit('roomUpdate', room);
      }
    }
  });
});

server.listen(3001, () => console.log('Backend 3001 portunda dinliyor...'));
/**
 * Pruebas de Vecino Fresh (referidos). Sin base de datos: todo lo que se prueba
 * aquí son las funciones puras de utils/referidos.js.
 *
 *   node --test test/referidos.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const R = require('../utils/referidos');

// viernes 4 dic 2026, 12:00 MX (UTC-6), dentro de la campaña
const AHORA = new Date('2026-12-04T18:00:00Z');
const DIA = 86400000;
const hace = (n) => new Date(AHORA.getTime() - n * DIA);
const CFG = R.normalizarConfig({ activa: true });

const ana = { _id: 'ana', nombre: 'ana maría lópez - Centro', telefono: '+52 771 111 1111', telefonoSecundario: '771-222-2222', direccion: 'Calle Hidalgo 12, Centro, Pachuca', gpsLink: 'https://maps.app.goo.gl/ANA123' };
const evaluar = (o = {}) => R.evaluarInvitacion({
    cfg: CFG, ahora: AHORA, invita: ana, telefonoInvitado: '7713333333', invitado: null,
    ventasInvitado: [], yaInvitado: false, pedido: { despensa: 'Familiar', total: 450 }, direccionPedido: 'Av. Juárez 300, Periodistas',
    ...o,
});

// ---------------------------------------------------------------------------
test('elegibilidad por días sin comprar', async (t) => {
    await t.test('179 y 180 días: no aplica; 181: sí', () => {
        assert.deepStrictEqual(evaluar({ ventasInvitado: [{ despensa: 'Familiar', createdAt: hace(179) }] }), { aplica: false, motivo: 'Ya pidió hace 179 días' });
        assert.deepStrictEqual(evaluar({ ventasInvitado: [{ despensa: 'Familiar', createdAt: hace(180) }] }), { aplica: false, motivo: 'Ya pidió hace 180 días' });
        assert.strictEqual(evaluar({ ventasInvitado: [{ despensa: 'Familiar', createdAt: hace(181) }] }).aplica, true);
    });

    await t.test('motivo corto con los días ("Ya pidió hace 12 días", hoy, ayer)', () => {
        assert.strictEqual(evaluar({ ventasInvitado: [{ despensa: 'Pedido', createdAt: hace(12) }] }).motivo, 'Ya pidió hace 12 días');
        assert.strictEqual(evaluar({ ventasInvitado: [{ despensa: 'Pedido', createdAt: hace(0) }] }).motivo, 'Ya pidió hoy');
        assert.strictEqual(evaluar({ ventasInvitado: [{ despensa: 'Pedido', createdAt: hace(1) }] }).motivo, 'Ya pidió ayer');
    });

    await t.test('las reposiciones no cuentan como compra', () => {
        const r = evaluar({ ventasInvitado: [{ despensa: 'reposicion', createdAt: hace(3) }, { despensa: '', createdAt: hace(5) }] });
        assert.strictEqual(r.aplica, true);
    });

    await t.test('ficha previa a nov 2025 sin pedidos en la BD: sí aplica', () => {
        const ficha = { _id: 'vieja', nombre: 'Rosa', telefono: '7713333333', createdAt: new Date('2025-03-01') };
        assert.strictEqual(evaluar({ invitado: ficha, ventasInvitado: [] }).aplica, true);
    });

    await t.test('los días se configuran', () => {
        const cfg = R.normalizarConfig({ activa: true, diasInactividad: 30 });
        assert.strictEqual(evaluar({ cfg, ventasInvitado: [{ despensa: 'Familiar', createdAt: hace(31) }] }).aplica, true);
    });
});

// ---------------------------------------------------------------------------
test('quién invita y a quién', async (t) => {
    await t.test('sin quien invita (número que no es cliente con compras)', () => {
        assert.deepStrictEqual(evaluar({ invita: null }), { aplica: false, motivo: 'No encontramos a nadie con ese número' });
    });

    await t.test('autorreferido con el principal, con el secundario de quien invita y con el del invitado', () => {
        assert.strictEqual(evaluar({ telefonoInvitado: '7711111111' }).motivo, 'Es tu propio número');
        assert.strictEqual(evaluar({ telefonoInvitado: '+52 (771) 222-2222' }).motivo, 'Es tu propio número');
        const invitado = { _id: 'otro', telefono: '7719999999', telefonoSecundario: '7712222222' };
        assert.strictEqual(evaluar({ telefonoInvitado: '7719999999', invitado }).motivo, 'Es tu propio número');
    });

    await t.test('invitado repetido', () => {
        assert.deepStrictEqual(evaluar({ yaInvitado: true }), { aplica: false, motivo: 'Ya usó una invitación' });
    });

    await t.test('misma dirección (pedido o ficha) o mismo gpsLink: bloquea', () => {
        assert.strictEqual(evaluar({ direccionPedido: 'calle hidalgo 12 centro pachuca' }).motivo, 'Misma dirección');
        assert.strictEqual(evaluar({ invitado: { _id: 'x', telefono: '7713333333', direccion: 'CALLE HIDALGO #12, CENTRO, PACHUCA' } }).motivo, 'Misma dirección');
        assert.strictEqual(evaluar({ invitado: { _id: 'x', telefono: '7713333333', direccion: 'Otra 1, Otra col', gpsLink: 'https://maps.app.goo.gl/ANA123' } }).motivo, 'Misma dirección');
        // direcciones cortas o vacías no se comparan
        assert.strictEqual(evaluar({ direccionPedido: '' }).aplica, true);
    });

    await t.test('formatos de teléfono distintos del invitado', () => {
        for (const tel of ['7713333333', '+52 771 333 3333', '771-333-3333', '(771) 333 33 33', '5217713333333']) {
            assert.strictEqual(evaluar({ telefonoInvitado: tel }).aplica, true, tel);
        }
        assert.strictEqual(evaluar({ telefonoInvitado: '12345' }).motivo, 'Falta el número del cliente nuevo');
    });

    await t.test('teléfonos de una ficha: principal y secundario normalizados', () => {
        assert.deepStrictEqual(R.telefonosDe(ana), ['7711111111', '7712222222']);
        assert.deepStrictEqual(R.telefonosDe({ telefono: '771 111 1111', telefonoSecundario: '+527711111111' }), ['7711111111']);
    });

    await t.test('solo se muestra el primer nombre de quien invita', () => {
        assert.strictEqual(R.primerNombre(ana.nombre), 'Ana');
        assert.strictEqual(R.primerNombre('  JOSÉ  Luis - Tizayuca'), 'José');
        assert.strictEqual(R.primerNombre(''), '');
    });
});

// ---------------------------------------------------------------------------
test('mínimo del pedido', async (t) => {
    await t.test('con despensa siempre aplica', () => {
        assert.strictEqual(evaluar({ pedido: { despensa: 'Especial', total: 100 } }).aplica, true);
        assert.strictEqual(evaluar({ pedido: { tieneDespensa: true, total: 0 } }).aplica, true);
    });

    await t.test('"Pedido" de $319 no, de $320 sí', () => {
        assert.deepStrictEqual(evaluar({ pedido: { despensa: 'Pedido', total: 319 } }), { aplica: false, motivo: 'Falta llegar a $320' });
        assert.strictEqual(evaluar({ pedido: { despensa: 'Pedido', total: 320 } }).aplica, true);
    });

    await t.test('el envío no cuenta para el mínimo', () => {
        assert.strictEqual(evaluar({ pedido: { despensa: 'Pedido', total: 335, envio: 35 } }).motivo, 'Falta llegar a $320');
        assert.strictEqual(evaluar({ pedido: { despensa: 'Pedido', total: 355, envio: 35 } }).aplica, true);
    });

    await t.test('el mínimo se configura', () => {
        const cfg = R.normalizarConfig({ activa: true, minimoPedido: 500 });
        assert.strictEqual(evaluar({ cfg, pedido: { despensa: 'Pedido', total: 499 } }).motivo, 'Falta llegar a $500');
    });
});

// ---------------------------------------------------------------------------
test('campaña e interruptor', async (t) => {
    await t.test('apagada: no aplica nada', () => {
        assert.deepStrictEqual(evaluar({ cfg: R.normalizarConfig({ activa: false }) }), { aplica: false, motivo: 'La campaña no está activa' });
    });

    await t.test('por defecto viene apagada', () => {
        assert.strictEqual(R.normalizarConfig({}).activa, false);
        assert.strictEqual(R.normalizarConfig({ activa: 'true' }).activa, false);
    });

    await t.test('vigencia por fechas, en día de México', () => {
        assert.strictEqual(R.campanaVigente(CFG, new Date('2026-11-27T06:00:00Z')), true);  // 27 nov 00:00 MX
        assert.strictEqual(R.campanaVigente(CFG, new Date('2026-11-27T05:59:59Z')), false); // 26 nov 23:59 MX
        assert.strictEqual(R.campanaVigente(CFG, new Date('2027-01-01T05:59:59Z')), true);  // 31 dic 23:59 MX
        assert.strictEqual(R.campanaVigente(CFG, new Date('2027-01-01T06:00:00Z')), false);
    });

    await t.test('la config valida y completa lo que falte', () => {
        const c = R.normalizarConfig({ activa: true, regalosInvitado: ['  ', 'Mango'], topeSemanal: 'x', minimoPedido: -5 });
        assert.deepStrictEqual(c.regalosInvitado, ['Mango']);
        assert.strictEqual(c.topeSemanal, 5);
        assert.strictEqual(c.minimoPedido, 320);
        assert.deepStrictEqual(c.regalosInvita, ['500 g de milanesa de cerdo empanizada', '1/2 pechuga de pollo aplanada']);
    });
});

// ---------------------------------------------------------------------------
test('regalos', async (t) => {
    const OP_INVITA = CFG.regalosInvita;

    await t.test('el invitado elige; si no eligió o no existe la opción, la primera', () => {
        assert.strictEqual(R.elegirOpcion('1 kg de aguacate', CFG.regalosInvitado), '1 kg de aguacate');
        assert.strictEqual(R.elegirOpcion('', CFG.regalosInvitado), '1 penca de plátano');
        assert.strictEqual(R.elegirOpcion('Caviar', CFG.regalosInvitado), '1 penca de plátano');
    });

    await t.test('textos para regaloPromo', () => {
        assert.strictEqual(R.textoRegaloInvitado('1 kg de aguacate', 'Ana'), '1 kg de aguacate (invitado por Ana)');
        assert.strictEqual(R.textoRegaloInvita('1/2 pechuga de pollo aplanada', 'Luis'), '1/2 pechuga de pollo aplanada (por invitar a Luis)');
        assert.strictEqual(R.sumarTextos('1 kg de limón', ['a', 'b']), '1 kg de limón, a, b');
        assert.strictEqual(R.sumarTextos('', ['a']), 'a');
    });

    await t.test('tope semanal: la 5ª da regalo, la 6ª no', () => {
        assert.strictEqual(R.excedeTope(4, 5), false); // ya tenía 4: esta es la 5ª
        assert.strictEqual(R.excedeTope(5, 5), true);  // ya tenía 5: esta es la 6ª
    });

    await t.test('la semana del tope empieza el lunes 00:00 MX', () => {
        assert.strictEqual(R.inicioSemanaTope(AHORA).toISOString(), '2026-11-30T06:00:00.000Z');
    });

    const pend = (id, diasAtras, extra = {}) => ({
        _id: id, createdAt: hace(diasAtras), invitadoNombre: `Inv${id}`,
        regaloInvita: { estado: 'pendiente', venceAt: R.venceEn(hace(diasAtras), 30) }, ...extra,
    });

    await t.test('el de quien invita: elegido o, si no, la primera opción', () => {
        assert.deepStrictEqual(R.asignarRegalosInvita([pend(1, 2)], ['1/2 pechuga de pollo aplanada'], OP_INVITA, AHORA).map((a) => a.elegido), ['1/2 pechuga de pollo aplanada']);
        assert.deepStrictEqual(R.asignarRegalosInvita([pend(1, 2)], [], OP_INVITA, AHORA).map((a) => a.elegido), ['500 g de milanesa de cerdo empanizada']);
    });

    await t.test('varios acumulados se aplican todos, con opciones combinadas y en orden', () => {
        const r = R.asignarRegalosInvita([pend('b', 1), pend('a', 5), pend('c', 0.5)], ['1/2 pechuga de pollo aplanada', '500 g de milanesa de cerdo empanizada'], OP_INVITA, AHORA);
        assert.deepStrictEqual(r.map((x) => [x.id, x.elegido]), [
            ['a', '1/2 pechuga de pollo aplanada'],
            ['b', '500 g de milanesa de cerdo empanizada'],
            ['c', '500 g de milanesa de cerdo empanizada'], // sin elección: la primera
        ]);
    });

    await t.test('solo en un pedido posterior al primer pedido del invitado', () => {
        const ganado = pend(1, 0); // ganado "ahora"
        assert.strictEqual(R.asignarRegalosInvita([ganado], [], OP_INVITA, new Date(AHORA.getTime() - 60000)).length, 0); // pedido de antes
        assert.strictEqual(R.asignarRegalosInvita([ganado], [], OP_INVITA, new Date(AHORA.getTime() + 60000)).length, 1);
    });

    await t.test('vence a los 30 días', () => {
        assert.strictEqual(R.asignarRegalosInvita([pend(1, 29)], [], OP_INVITA, AHORA).length, 1);
        assert.strictEqual(R.asignarRegalosInvita([pend(1, 30)], [], OP_INVITA, AHORA).length, 0);
        assert.strictEqual(R.estadoVisible(pend(1, 31), AHORA), 'vencido');
        assert.strictEqual(R.estadoVisible(pend(1, 3), AHORA), 'pendiente');
    });

    await t.test('excede_tope, aplicados y cancelados no se aplican', () => {
        const xs = ['excede_tope', 'aplicado', 'cancelado', 'vencido'].map((e, i) => pend(i, 2, { regaloInvita: { estado: e, venceAt: R.venceEn(hace(2), 30) } }));
        assert.strictEqual(R.asignarRegalosInvita(xs, [], OP_INVITA, AHORA).length, 0);
    });
});

// ---------------------------------------------------------------------------
test('cancelación', async (t) => {
    const ref = (estadoRegalo) => ({ estado: 'activo', regaloInvita: { estado: estadoRegalo, venceAt: R.venceEn(hace(2), 30) } });

    await t.test('antes de aplicar: se cancela la invitación y el regalo de quien invita', () => {
        assert.deepStrictEqual(R.alCancelarInvitacion(ref('pendiente')), { estado: 'cancelado', vigente: false, 'regaloInvita.estado': 'cancelado', motivo: 'Se borró el primer pedido del invitado' });
        assert.strictEqual(R.alCancelarInvitacion(ref('excede_tope'))['regaloInvita.estado'], 'cancelado');
    });

    await t.test('después de aplicar: la invitación se cancela pero el regalo ya entregado queda', () => {
        const r = R.alCancelarInvitacion(ref('aplicado'));
        assert.strictEqual(r.estado, 'cancelado');
        assert.strictEqual(r.vigente, false); // el teléfono puede volver a ser invitado
        assert.strictEqual(r['regaloInvita.estado'], 'aplicado');
    });

    await t.test('si se borra el pedido donde se aplicó el regalo de quien invita, vuelve a pendiente', () => {
        assert.strictEqual(R.alBorrarPedidoConRegalo(ref('aplicado'), AHORA)['regaloInvita.estado'], 'pendiente');
        const viejo = { estado: 'activo', regaloInvita: { estado: 'aplicado', venceAt: hace(1) } };
        assert.strictEqual(R.alBorrarPedidoConRegalo(viejo, AHORA)['regaloInvita.estado'], 'vencido');
        const cancelado = { estado: 'cancelado', regaloInvita: { estado: 'aplicado', venceAt: R.venceEn(AHORA, 5) } };
        assert.strictEqual(R.alBorrarPedidoConRegalo(cancelado, AHORA)['regaloInvita.estado'], 'cancelado');
    });
});

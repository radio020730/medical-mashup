const base = 'https://apis.data.go.kr/B552657/';
const routes = {
    hospital: { service: 'HsptlAsembySearchService', list: 'getHsptlMdcncListInfoInqire', detail: 'getHsptlBassInfoInqire' },
    pharmacy: { service: 'ErmctInsttInfoInqireService', list: 'getParmacyListInfoInqire', detail: 'getParmacyBassInfoInqire' },
    emergency: { service: 'ErmctInfoInqireService', list: 'getEgytListInfoInqire', detail: 'getEgytBassInfoInqire', beds: 'getEmrrmRltmUsefulSckbdInfoInqire' }
};
function error(statusCode, message) {
    return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify({ error: message }) };
}
async function request(event, kind) {
    if (event.httpMethod !== 'GET') return error(405, 'GET 요청만 가능합니다.');
    const q = event.queryStringParameters || {};
    const action = q.action || 'list';
    const route = routes[kind];
    if (!['list', 'detail', 'beds'].includes(action) || !route[action]) return error(400, '지원하지 않는 기능입니다.');
    const key = process.env.MEDICAL_API_KEY;
    if (!key) return error(500, 'MEDICAL_API_KEY 환경변수를 설정하세요.');
    const p = new URLSearchParams({ serviceKey: key.trim(), pageNo: String(Math.max(1, Math.min(10000, parseInt(q.page, 10) || 1))), numOfRows: action === 'beds' ? '100' : action === 'detail' ? '1' : '10' });
    if (action === 'detail') {
        if (!/^[A-Za-z0-9]{1,20}$/.test(q.hpid || '')) return error(400, '기관 ID가 필요합니다.');
        p.set('HPID', q.hpid);
    } else {
        const city = (q.province || '').trim().slice(0, 16);
        const district = (q.district || '').trim().slice(0, 60);
        if (!city || (action === 'beds' && !district)) return error(400, '조회 지역을 입력하세요.');
        p.set(action === 'beds' ? 'STAGE1' : 'Q0', city);
        if (district) p.set(action === 'beds' ? 'STAGE2' : 'Q1', district);
        if (action === 'list') {
            if (q.keyword) p.set('QN', q.keyword.trim().slice(0, 100));
            if (kind !== 'emergency' && /^[1-8]$/.test(q.day || '')) p.set('QT', q.day);
            if (kind === 'hospital' && /^D0(?:0[1-9]|[12][0-9])$/.test(q.department || '')) p.set('QD', q.department);
        }
    }
    try {
        const response = await fetch(`${base}${route.service}/${route[action]}?${p}`, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) return error(502, `공공데이터 서버 HTTP 오류 (${response.status})`);
        const xml = await response.text();
        if (!xml.trim().startsWith('<')) return error(502, '공공데이터 응답 형식이 올바르지 않습니다.');
        return { statusCode: 200, headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' }, body: xml };
    } catch (_) {
        return error(502, '공공데이터 서버 연결이 지연되거나 실패했습니다. 다시 시도하세요.');
    }
}
module.exports = { request };

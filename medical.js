
const kakaoKey = '1b537f6f5a4291ff962aa78a46fc04dd';
const $ = id => document.getElementById(id);
const labels = { hospital: '병원', pharmacy: '약국', emergency: '응급의료기관' };
const weekdays = ['월', '화', '수', '목', '금', '토', '일', '공휴일'];

let mode = 'hospital';
let page = 1;
let total = 0;
let activeQuery = null;
let records = [];
let markers = [];
let map, infoWindow, myMarker, geocoder;
let busy = false;
let detailSequence = 0;
let bedsSequence = 0;
let mapReady = false;
let locationRegion = null;

const aliases = {
    서울: '서울특별시',
    부산: '부산광역시',
    대구: '대구광역시',
    인천: '인천광역시',
    광주: '광주광역시',
    대전: '대전광역시',
    울산: '울산광역시',
    세종: '세종특별자치시',
    경기: '경기도',
    강원: '강원특별자치도',
    강원도: '강원특별자치도',
    충북: '충청북도',
    충남: '충청남도',
    전북: '전북특별자치도',
    전라북도: '전북특별자치도',
    전남: '전라남도',
    경북: '경상북도',
    경남: '경상남도',
    제주: '제주특별자치도',
    제주도: '제주특별자치도'
};

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

function get(item, ...names) {
    for (const name of names) {
        const value = item[name.toLowerCase()];
        if (value !== undefined && value !== '') return value;
    }
    return '';
}

function nameOf(item) {
    return get(item, 'dutyName') || '기관명 정보 없음';
}

function showStatus(text, type = 'info') {
    $('status').className = `alert alert-${type}`;
    $('status').textContent = text;
}

function setBusy(value) {
    busy = value;

    $('searchButton').disabled = value;
    $('bedsButton').disabled = value;
    $('locationButton').disabled = value;

    ['province', 'district', 'department', 'day', 'keyword']
        .forEach(id => $(id).disabled = value);

    document.querySelectorAll('#tabs button').forEach(button => {
        button.disabled = value;
    });

    $('prev').disabled = value || !activeQuery || page <= 1;
    $('next').disabled = value || !activeQuery || page * 10 >= total;
}

async function api(kind, query) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    try {
        const response = await fetch(
            `/.netlify/functions/${kind}?${new URLSearchParams(query)}`,
            {
                cache: 'no-store',
                signal: controller.signal
            }
        );

        if (!response.ok) {
            let message = `서버 요청 실패 (${response.status})`;

            try {
                message = (await response.json()).error || message;
            } catch (_) {}

            throw new Error(message);
        }

        const xml = new DOMParser().parseFromString(
            await response.text(),
            'application/xml'
        );

        if (xml.querySelector('parsererror')) {
            throw new Error('XML 응답을 읽을 수 없습니다.');
        }

        const code = xml.querySelector(
            'resultCode, returnReasonCode'
        )?.textContent.trim();

        if (code === '03') {
            return { items: [], total: 0 };
        }

        if (code !== '00') {
            const message = xml.querySelector(
                'resultMsg, returnAuthMsg, errMsg'
            )?.textContent || '인증키 또는 요청 조건을 확인하세요.';

            throw new Error(
                `API 오류 (${code || '응답 코드 없음'}): ${message}`
            );
        }

        const items = [...xml.querySelectorAll('items > item')].map(item =>
            Object.fromEntries(
                [...item.children].map(node => [
                    node.tagName.toLowerCase(),
                    node.textContent.trim()
                ])
            )
        );

        const count = parseInt(
            xml.querySelector('totalCount')?.textContent,
            10
        );

        return {
            items,
            total: Number.isFinite(count) && count >= 0
                ? count
                : items.length
        };

    } catch (error) {
        if (controller.signal.aborted) {
            throw new Error(
                '조회 시간이 초과되었습니다. 다시 시도하세요.'
            );
        }

        if (error instanceof TypeError) {
            throw new Error(
                '서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.'
            );
        }

        throw error;

    } finally {
        clearTimeout(timer);
    }
}

function initMap() {
    if (kakaoKey === 'YOUR_KAKAO_JS_KEY') {
        $('mapStatus').textContent =
            'medical.js에 카카오 JavaScript 키를 입력하세요.';
        return;
    }

    const script = document.createElement('script');

    script.src =
        `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(kakaoKey)}&libraries=services&autoload=false`;

    script.onload = () => {
        if (!window.kakao?.maps?.load) {
            $('mapStatus').textContent =
                '카카오맵 키와 등록 도메인을 확인하세요.';
            return;
        }

        kakao.maps.load(() => {
            map = new kakao.maps.Map($('map'), {
                center: new kakao.maps.LatLng(37.5665, 126.978),
                level: 7
            });

            infoWindow = new kakao.maps.InfoWindow({
                zIndex: 3
            });

            geocoder = new kakao.maps.services.Geocoder();
            mapReady = true;

            map.addControl(
                new kakao.maps.ZoomControl(),
                kakao.maps.ControlPosition.RIGHT
            );

            drawMarkers();

            if (activeQuery) renderResults();
        });
    };

    script.onerror = () => {
        $('mapStatus').textContent =
            '카카오맵을 불러오지 못했습니다. 키와 도메인을 확인하세요.';
    };

    document.head.appendChild(script);
}

function clearMarkers() {
    markers.forEach(marker => marker?.setMap(null));
    markers = [];
    infoWindow?.close();
}

function drawMarkers() {
    if (!mapReady) return;

    clearMarkers();

    const bounds = new kakao.maps.LatLngBounds();
    let count = 0;

    markers = records.map((item, i) => {
        const lat = Number(get(item, 'wgs84Lat', 'latitude'));
        const lon = Number(get(item, 'wgs84Lon', 'longitude'));

        if (
            !Number.isFinite(lat) ||
            !Number.isFinite(lon) ||
            lat < 32 ||
            lat > 39 ||
            lon < 124 ||
            lon > 132
        ) {
            return null;
        }

        const position = new kakao.maps.LatLng(lat, lon);

        const marker = new kakao.maps.Marker({
            map,
            position
        });

        bounds.extend(position);
        count++;

        kakao.maps.event.addListener(marker, 'click', () => {
            focusItem(i, true);
        });

        return marker;
    });

    const showMyLocation = updateLocationMarker(activeQuery);

    if (showMyLocation) {
        bounds.extend(locationRegion.position);
    }

    if (count + Number(showMyLocation) > 1) {
        map.setBounds(bounds);

    } else if (count === 1) {
        map.setCenter(markers.find(Boolean).getPosition());
        map.setLevel(4);

    } else if (showMyLocation) {
        map.setCenter(locationRegion.position);
        map.setLevel(5);
    }

    $('mapStatus').textContent = records.length
        ? `현재 페이지 ${records.length}개 중 좌표가 있는 ${count}개 기관을 표시합니다.`
        : '검색 결과의 위치를 지도에 표시합니다.';
}

function focusItem(index, fromMarker = false) {
    const item = records[index];
    const marker = markers[index];

    if (marker && mapReady) {
        if (!fromMarker) {
            map.panTo(marker.getPosition());
        }

        infoWindow.setContent(`
            <div style="padding:10px;max-width:210px;white-space:normal;overflow-wrap:anywhere;font-size:12px">
                <strong>${escapeHtml(nameOf(item))}</strong><br>
                ${escapeHtml(get(item, 'dutyAddr'))}
            </div>
        `);

        infoWindow.open(map, marker);
    }

    document.querySelectorAll('.result-card').forEach((card, i) => {
        card.classList.toggle('selected', i === index);
    });

    if (fromMarker) {
        const card = $(`item-${index}`);

        if (card) {
            $('results').scrollTop =
                card.offsetTop - $('results').offsetTop;
        }
    }
}

function resetResults() {
    records = [];
    total = 0;
    page = 1;
    activeQuery = null;

    clearMarkers();
    updateLocationMarker();

    detailSequence++;

    $('count').textContent = '0건';
    $('pageInfo').textContent = '1 페이지';

    $('results').innerHTML =
        '<p class="text-secondary mb-0">조회 결과가 여기에 표시됩니다.</p>';

    $('mapStatus').textContent = mapReady
        ? '검색 결과의 위치를 지도에 표시합니다.'
        : $('mapStatus').textContent;

    $('bedsSection').classList.add('d-none');
    $('bedsResults').replaceChildren();
    $('bedsStatus').textContent = '';

    bedsSequence++;

    setBusy(false);
}

function setMode(value) {
    if (busy || value === mode) return;

    mode = value;

    document.querySelectorAll('#tabs button').forEach(button => {
        button.classList.toggle(
            'active',
            button.dataset.mode === mode
        );

        if (button.dataset.mode === mode) {
            button.setAttribute('aria-current', 'page');
        } else {
            button.removeAttribute('aria-current');
        }
    });

    $('departmentWrap').classList.toggle(
        'd-none',
        mode !== 'hospital'
    );

    $('dayWrap').classList.toggle(
        'd-none',
        mode === 'emergency'
    );

    $('bedsButton').classList.toggle(
        'd-none',
        mode !== 'emergency'
    );

    $('resultTitle').textContent = `${labels[mode]} 검색 결과`;
    $('keyword').placeholder = `${labels[mode]} 이름`;

    resetResults();
    showStatus(`${labels[mode]} 검색 조건을 입력하세요.`);
}

function normalizeDistrict(value) {
    const district = String(value || '')
        .trim()
        .replace(/\s+/g, ' ');

    const match = district.match(/^\S+시\s+(\S+구)$/);

    return match ? match[1] : district;
}

function updateLocationMarker(query = null) {
    if (!mapReady || !myMarker || !locationRegion) {
        return false;
    }

    const province = query
        ? query.province
        : $('province').value;

    const district = query
        ? query.district
        : normalizeDistrict($('district').value);

    const same =
        province === locationRegion.province &&
        (!district || district === locationRegion.district);

    myMarker.setMap(same ? map : null);

    return same;
}

function readQuery() {
    const province = $('province').value;
    const district = normalizeDistrict($('district').value);

    if (!province) {
        throw new Error('시·도를 선택하세요.');
    }

    if (district && (aliases[district] || district) === province) {
        throw new Error(
            '시·군·구에는 시·도와 다른 지역명을 입력하세요.'
        );
    }

    $('district').value = district;

    return {
        province: $('province').value,
        district: $('district').value.trim(),
        keyword: $('keyword').value.trim(),
        day: mode === 'emergency' ? '' : $('day').value,
        department: mode === 'hospital'
            ? $('department').value
            : ''
    };
}

function formatTime(value) {
    if (!/^\d{3,4}$/.test(value || '')) return '';

    const v = value.padStart(4, '0');

    if (
        Number(v.slice(0, 2)) > 24 ||
        Number(v.slice(2)) > 59 ||
        (v.slice(0, 2) === '24' && v.slice(2) !== '00')
    ) {
        return '';
    }

    return `${v.slice(0, 2)}:${v.slice(2)}`;
}

function hours(item, day) {
    const start = formatTime(get(item, `dutyTime${day}s`));
    const end = formatTime(get(item, `dutyTime${day}c`));

    return start && end &&
        !(start === '00:00' && end === '00:00')
        ? `${start} ~ ${end}`
        : '정보 없음';
}

function renderResults() {
    $('count').textContent = `총 ${total}건`;

    $('pageInfo').textContent =
        `${page} / ${Math.max(1, Math.ceil(total / 10))} 페이지`;

    $('results').replaceChildren();

    if (!records.length) {
        $('results').innerHTML =
            '<p class="text-secondary mb-0">검색 결과가 없습니다.</p>';

        return;
    }

    records.forEach((item, i) => {
        const card = document.createElement('article');

        card.className = 'card result-card mb-3';
        card.id = `item-${i}`;

        const badge =
            get(item, 'dutyDivNam', 'dutyEmclsName') ||
            labels[mode];

        const phone = get(item, 'dutyTel1', 'dutyTel3');
        const day = activeQuery.day;

        card.innerHTML = `
            <div class="card-body">
                <span class="badge text-bg-info mb-2">
                    ${escapeHtml(badge)}
                </span>

                <h3 class="h6 fw-bold">
                    ${escapeHtml(nameOf(item))}
                </h3>

                <p class="small mb-1">
                    ${escapeHtml(get(item, 'dutyAddr') || '주소 정보 없음')}
                </p>

                <p class="small mb-2">
                    전화: ${escapeHtml(phone || '정보 없음')}
                </p>

                ${day ? `
                    <p class="small">
                        ${weekdays[Number(day) - 1]}:
                        ${escapeHtml(hours(item, day))}
                    </p>
                ` : ''}

                <div class="d-flex flex-wrap gap-2">
                    <button class="btn btn-outline-primary btn-sm locate">
                        지도 위치
                    </button>

                    <button class="btn btn-primary btn-sm detail">
                        상세정보
                    </button>
                </div>
            </div>
        `;

        card.querySelector('.locate').disabled =
            !mapReady || !markers[i];

        card.querySelector('.locate').addEventListener(
            'click',
            () => focusItem(i)
        );

        card.querySelector('.detail').disabled =
            !get(item, 'hpid');

        card.querySelector('.detail').addEventListener(
            'click',
            () => showDetail(item)
        );

        $('results').appendChild(card);
    });

    $('results').scrollTop = 0;
}

async function search(targetPage, newSearch = false) {
    if (busy) return;

    if (newSearch) {
        try {
            activeQuery = readQuery();

        } catch (error) {
            showStatus(error.message, 'warning');
            return;
        }

        $('bedsSection').classList.add('d-none');
        bedsSequence++;
    }

    if (
        !activeQuery ||
        targetPage < 1 ||
        (!newSearch &&
            targetPage > Math.max(1, Math.ceil(total / 10)))
    ) {
        return;
    }

    setBusy(true);
    showStatus('공공데이터를 조회하고 있습니다.');

    try {
        const result = await api(mode, {
            action: 'list',
            ...activeQuery,
            page: targetPage
        });

        page = targetPage;
        total = result.total;
        records = result.items;

        drawMarkers();
        renderResults();

        showStatus(
            `${activeQuery.province} ${activeQuery.district} ${labels[mode]} 조회 결과: 총 ${total}건`,
            records.length ? 'success' : 'warning'
        );

    } catch (error) {
        resetResults();
        showStatus(error.message, 'danger');

    } finally {
        setBusy(false);
    }
}

async function showDetail(item) {
    if (busy) return;

    const seq = ++detailSequence;
    const kind = mode;

    $('detailTitle').textContent = nameOf(item);

    $('detailBody').textContent =
        '기관 상세정보를 조회하고 있습니다.';

    const modal = bootstrap.Modal.getOrCreateInstance(
        $('detailModal')
    );

    modal.show();

    try {
        const result = await api(kind, {
            action: 'detail',
            hpid: get(item, 'hpid')
        });

        if (seq !== detailSequence) return;

        if (!result.items.length) {
            $('detailBody').textContent =
                '제공된 상세정보가 없습니다.';
            return;
        }

        const data = result.items[0];

        const fields = [
            ['기관명', nameOf(data)],
            ['주소', get(data, 'dutyAddr')],
            ['대표전화', get(data, 'dutyTel1')],
            ['응급실 전화', get(data, 'dutyTel3')],
            ['진료과목', get(data, 'dgidIdName')],
            ['기관 설명', get(data, 'dutyInf')],
            ['찾아가는 길', get(data, 'dutyMapimg')]
        ];

        $('detailBody').innerHTML = `
            <dl class="row small">
                ${fields.filter(([label, value]) => value)
                    .map(([label, value]) => `
                        <dt class="col-4">${label}</dt>
                        <dd class="col-8">
                            ${escapeHtml(value)}
                        </dd>
                    `).join('')}
            </dl>

            <h3 class="h6">요일별 진료·운영시간</h3>

            <div class="table-responsive">
                <table class="table table-sm table-bordered mb-2">
                    <tbody>
                        ${weekdays.map((day, i) => `
                            <tr>
                                <th scope="row">${day}</th>
                                <td>
                                    ${escapeHtml(hours(data, i + 1))}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>

            <p class="small text-secondary mb-0">
                미제공 시간은 휴무로 단정할 수 없습니다.
                방문 전 전화로 확인하세요.
            </p>
        `;

    } catch (error) {
        if (seq === detailSequence) {
            $('detailBody').textContent = error.message;
        }
    }
}

function bedValue(item, field) {
    const value = get(item, field);

    if (!value) return '정보 없음';

    if (!/^\d+$/.test(value)) {
        return `확인 필요 (원자료: ${value})`;
    }

    return `${value}개`;
}

async function searchBeds() {
    if (busy) return;

    let query;

    try {
        query = readQuery();

    } catch (error) {
        showStatus(error.message, 'warning');
        return;
    }

    if (!query.district) {
        showStatus(
            '가용병상 조회를 위해 시·군·구를 입력하세요.',
            'warning'
        );

        $('district').focus();
        return;
    }

    const seq = ++bedsSequence;

    setBusy(true);

    $('bedsSection').classList.remove('d-none');

    $('bedsStatus').textContent =
        '가용병상 정보를 조회하고 있습니다.';

    $('bedsResults').replaceChildren();

    try {
        const result = await api('emergency', {
            action: 'beds',
            province: query.province,
            district: query.district
        });

        if (seq !== bedsSequence) return;

        $('bedsStatus').textContent =
            `${query.province} ${query.district} · ${result.items.length}건 표시 (전체 ${result.total}건, 최대 100건) · 조회 시각 ${
                new Date().toLocaleString('ko-KR', {
                    timeZone: 'Asia/Seoul'
                })
            }`;

        if (!result.items.length) {
            $('bedsResults').textContent =
                '조회된 가용병상 정보가 없습니다.';
        }

        result.items.forEach(item => {
            const matched = records.find(record =>
                get(record, 'hpid') === get(item, 'hpid')
            );

            const col = document.createElement('div');

            col.className = 'col-12 col-md-6';

            col.innerHTML = `
                <article class="card h-100">
                    <div class="card-body">

                        <h3 class="h6 fw-bold">
                            ${escapeHtml(nameOf(item))}
                        </h3>

                        ${matched ? `
                            <p class="small">
                                ${escapeHtml(get(matched, 'dutyAddr'))}
                            </p>
                        ` : ''}

                        <p class="small mb-2">
                            응급실 전화:
                            ${escapeHtml(get(item, 'dutyTel3') || '정보 없음')}
                        </p>

                        <div class="table-responsive">
                            <table class="table table-sm table-bordered mb-2">
                                <tbody>
                                    <tr>
                                        <th scope="row">응급실</th>
                                        <td>
                                            ${escapeHtml(bedValue(item, 'hvec'))}
                                        </td>
                                    </tr>

                                    <tr>
                                        <th scope="row">수술실</th>
                                        <td>
                                            ${escapeHtml(bedValue(item, 'hvoc'))}
                                        </td>
                                    </tr>

                                    <tr>
                                        <th scope="row">일반중환자실</th>
                                        <td>
                                            ${escapeHtml(bedValue(item, 'hvicc'))}
                                        </td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>

                        <p class="small text-secondary mb-0">
                            기관 입력일시:
                            ${escapeHtml(get(item, 'hvidate') || '정보 없음')}
                        </p>

                    </div>
                </article>
            `;

            $('bedsResults').appendChild(col);
        });

    } catch (error) {
        if (seq === bedsSequence) {
            $('bedsStatus').textContent = error.message;
        }

    } finally {
        setBusy(false);

        $('bedsSection').scrollIntoView({
            behavior: 'smooth',
            block: 'start'
        });
    }
}

function locateMe() {
    if (busy) return;

    if (!mapReady) {
        $('locationStatus').textContent =
            '카카오맵이 준비되지 않았습니다.';
        return;
    }

    if (!navigator.geolocation) {
        $('locationStatus').textContent =
            '현재 위치 기능을 지원하지 않는 환경입니다.';
        return;
    }

    setBusy(true);

    $('locationStatus').textContent =
        '현재 위치 확인 중입니다.';

    myMarker?.setMap(null);
    myMarker = null;
    locationRegion = null;

    let finished = false;

    const timer = setTimeout(() => {
        finish('위치 확인 시간이 초과되었습니다. 다시 시도하세요.');
    }, 25000);

    function finish(message) {
        if (finished) return;

        finished = true;

        clearTimeout(timer);

        $('locationStatus').textContent = message;

        setBusy(false);
    }

    navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
            if (finished) return;

            if (
                !Number.isFinite(coords.latitude) ||
                !Number.isFinite(coords.longitude)
            ) {
                finish(
                    '현재 위치 좌표가 올바르지 않습니다. 지역을 직접 입력하세요.'
                );

                return;
            }

            const position = new kakao.maps.LatLng(
                coords.latitude,
                coords.longitude
            );

            geocoder.coord2RegionCode(
                coords.longitude,
                coords.latitude,
                (results, status) => {
                    if (finished) return;

                    if (
                        status !== kakao.maps.services.Status.OK ||
                        !results?.length
                    ) {
                        finish(
                            '주소 변환에 실패했습니다. 지역을 직접 입력하세요.'
                        );

                        return;
                    }

                    const region = results.find(
                        item => item.region_type === 'H'
                    ) || results[0];

                    const city =
                        aliases[region.region_1depth_name] ||
                        region.region_1depth_name;

                    if (![...$('province').options].some(
                        o => o.value === city
                    )) {
                        finish(
                            '현재 위치의 시·도를 확인할 수 없습니다. 지역을 직접 입력하세요.'
                        );

                        return;
                    }

                    let district = normalizeDistrict(
                        region.region_2depth_name
                    );

                    if ((aliases[district] || district) === city) {
                        district = '';
                    }

                    $('province').value = city;
                    $('district').value = district;

                    locationRegion = {
                        province: city,
                        district,
                        position
                    };

                    myMarker = new kakao.maps.CustomOverlay({
                        map,
                        position,
                        zIndex: 5,
                        yAnchor: 1.2,

                        content: `
                            <span style="
                                display:inline-block;
                                background:#0d6efd;
                                color:white;
                                padding:4px 9px;
                                border:2px solid white;
                                border-radius:14px;
                                box-shadow:0 1px 4px #777;
                                font-size:12px;
                                font-weight:bold;
                                white-space:nowrap;">
                                내 위치
                            </span>
                        `
                    });

                    resetResults();

                    map.setCenter(position);
                    map.setLevel(5);

                    showStatus(
                        '현재 위치의 지역으로 검색 조건을 변경했습니다. 검색하기를 누르세요.'
                    );

                    const accuracy =
                        Number.isFinite(coords.accuracy)
                            ? ` (예상 오차 약 ${Math.round(coords.accuracy)}m)`
                            : '';

                    finish(
                        `현재 위치 지역: ${city} ${region.region_2depth_name || ''}${accuracy}. 실제 지역과 다르면 직접 수정하세요.`
                    );
                }
            );
        },

        error => {
            const message = error.code === 1
                ? '위치 권한을 허용하거나 지역을 직접 입력하세요.'
                : error.code === 2
                    ? '현재 위치를 확인할 수 없습니다. 지역을 직접 입력하세요.'
                    : '위치 확인 시간이 초과되었습니다. 다시 시도하세요.';

            finish(message);
        },

        {
            enableHighAccuracy: true,
            timeout: 15000,
            maximumAge: 0
        }
    );
}

$('searchForm').addEventListener('submit', event => {
    event.preventDefault();
    search(1, true);
});

$('tabs').addEventListener('click', event => {
    const button = event.target.closest('[data-mode]');

    if (button) {
        setMode(button.dataset.mode);
    }
});

$('province').addEventListener('change', () => {
    if (busy) return;

    $('district').value = '';

    resetResults();

    showStatus('검색 조건을 입력하세요.');
});

['district', 'department', 'day', 'keyword'].forEach(id => {
    $(id).addEventListener('change', () => {
        if (busy) return;

        resetResults();

        showStatus(
            '검색 조건이 변경되었습니다. 검색하기를 누르세요.'
        );
    });
});

$('prev').addEventListener('click', () => {
    search(page - 1);
});

$('next').addEventListener('click', () => {
    search(page + 1);
});

$('bedsButton').addEventListener('click', searchBeds);

$('locationButton').addEventListener('click', locateMe);

window.addEventListener('resize', () => {
    if (mapReady) {
        const center = map.getCenter();

        map.relayout();
        map.setCenter(center);
    }
});

$('keyword').placeholder = '병원 이름';

initMap();

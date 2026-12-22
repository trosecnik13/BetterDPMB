const fs = require('fs');
const path = require('path');
const { FLEET_IMG_DIR } = require('./config');
const fleetData = require('./fleet.json');

const DPMB_FLEET_IMAGES = fleetData.fleetImages;
const KNOWN_VARIO_COUPLED = fleetData.knownVarioCoupled;
const KNOWN_EVO2_COUPLED = fleetData.knownEvo2Coupled;

async function ensureDpmbFleetImages() {
  await fs.promises.mkdir(FLEET_IMG_DIR, { recursive: true });
  const entries = Object.entries(DPMB_FLEET_IMAGES);
  const missing = [];
  for (const [filename, url] of entries) {
    const dest = path.join(FLEET_IMG_DIR, filename);
    try {
      const stat = await fs.promises.stat(dest);
      if (stat.size < 500) missing.push([filename, url, dest]);
    } catch {
      missing.push([filename, url, dest]);
    }
  }
  if (missing.length === 0) {
    console.log(`[Fleet] All ${entries.length} official DPMB images already cached in public/images/fleet`);
    return;
  }

  console.log(`[Fleet] Downloading ${missing.length} official vehicle images from dpmb.cz...`);
  let downloaded = 0;
  for (let i = 0; i < missing.length; i += 6) {
    const batch = missing.slice(i, i + 6);
    await Promise.all(
      batch.map(async ([filename, url, dest]) => {
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': 'BetterDPMB/1.0' },
            signal: AbortSignal.timeout(10000)
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          await fs.promises.writeFile(dest, buf);
          downloaded++;
        } catch (err) {
          console.warn(`[Fleet] Failed downloading ${filename}: ${err.message}`);
        }
      })
    );
  }
  console.log(`[Fleet] Downloaded ${downloaded}/${missing.length} DPMB vehicle images`);
}

function classifyVehicleType(routeType, lineName) {
  const cleanLine = String(lineName || '').trim();
  const isPureNumber = /^\d+$/.test(cleanLine);
  const lineNum = isPureNumber ? Number.parseInt(cleanLine, 10) : NaN;

  if (routeType === 0) return 'tram';
  if (routeType === 11 || (isPureNumber && lineNum >= 25 && lineNum <= 39)) return 'trolleybus';
  if (routeType === 2 || /^[SR]\d+/i.test(cleanLine)) return 'train';
  if (routeType === 3) return 'bus';

  if (isPureNumber && lineNum >= 1 && lineNum <= 12) return 'tram';
  return 'bus';
}

function resolveLineName(route, routeId) {
  if (route && route.shortName) return route.shortName;
  if (routeId) {
    const match = String(routeId).match(/^L([A-Z]?\d+)/i);
    if (match) return match[1];
    return String(routeId);
  }
  return '?';
}

function resolveVehicleModel(vehicleType, label, lineName, activeLabels = null) {
  const num = Number.parseInt(String(label || '').replace(/\D+/g, ''), 10);
  const lineStr = String(lineName || '').trim();
  const heavyCoupledLine = ['1', '3', '8', '12'].includes(lineStr);

  if (vehicleType === 'tram') {
    if (num >= 1069 && num <= 1132) {
      const known = KNOWN_VARIO_COUPLED[String(num)];
      const trailer = known && (!activeLabels || !activeLabels.has(String(known))) ? known : null;
      if (heavyCoupledLine) {
        return {
          displayLabel: trailer ? `${num} + ${trailer}` : `${num} + vlečňák`,
          isCoupledEstimated: !known,
          model: 'Tramvaj VARIO LF2R.E + VARIO LFR.E',
          shortModel: 'VarioLF2+LF',
          modelKey: 'variolf2_coupled',
          images: ['/images/fleet/vario_lf2.webp', '/images/fleet/vario_lf1.webp'],
          lowFloor: true,
          cardPay: true,
          operator: 'DPMB',
          lengthM: 39.9,
          capacity: 265,
          capacityDetail: '265 osob (163 + 102)'
        };
      }
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj VARIO LF2R.E',
        shortModel: 'VarioLF2',
        modelKey: 'variolf2',
        images: ['/images/fleet/vario_lf2.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 23.7,
        capacity: 163,
        capacityDetail: '163 osob'
      };
    }

    if (num >= 1822 && num <= 1865) {
      if (lineStr === '1') {
        const known = KNOWN_EVO2_COUPLED[String(num)];
        const candidate = known || (num % 2 === 0 ? num + 1 : num - 1);
        const trailer = !activeLabels || !activeLabels.has(String(candidate)) ? candidate : null;
        return {
          displayLabel: trailer ? `${num} + ${trailer}` : `${num} + 2. vůz`,
          isCoupledEstimated: !known,
          model: '2× Tramvaj EVO2 - DRAK (souprava)',
          shortModel: '2× EVO2',
          modelKey: 'evo2_coupled',
          images: ['/images/fleet/evo2.webp', '/images/fleet/evo2.webp'],
          lowFloor: true,
          cardPay: true,
          operator: 'DPMB',
          lengthM: 46.8,
          capacity: 342,
          capacityDetail: '342 osob (2× 171)'
        };
      }
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj EVO2 - DRAK',
        shortModel: 'EVO2',
        modelKey: 'evo2',
        images: ['/images/fleet/evo2.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 23.4,
        capacity: 171,
        capacityDetail: '171 osob'
      };
    }

    if (num >= 1760 && num <= 1799) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj Škoda 45T ForCity Smart',
        shortModel: '45T',
        modelKey: '45t',
        images: ['/images/fleet/45t.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 31.0,
        capacity: 233,
        capacityDetail: '233 osob'
      };
    }

    if (num >= 1901 && num <= 1949) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj Škoda 13T',
        shortModel: '13T',
        modelKey: '13t',
        images: ['/images/fleet/13t.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 31.1,
        capacity: 204,
        capacityDetail: '204 osob'
      };
    }

    if (num >= 1805 && num <= 1821) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj Škoda 03T Anitra',
        shortModel: 'Anitra',
        modelKey: 'anitra',
        images: ['/images/fleet/anitra.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 20.1,
        capacity: 155,
        capacityDetail: '155 osob'
      };
    }

    if (num >= 1729 && num <= 1735) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj KT8D5N',
        shortModel: 'KT8D5N',
        modelKey: 'kt8',
        images: ['/images/fleet/kt8d5n.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 31.2,
        capacity: 226,
        capacityDetail: '226 osob'
      };
    }

    if ((num >= 1701 && num <= 1728) || (num >= 1736 && num <= 1738)) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj KT8D5R.N2',
        shortModel: 'KT8R.N2',
        modelKey: 'kt8',
        images: ['/images/fleet/kt8d5rn2.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 31.2,
        capacity: 231,
        capacityDetail: '231 osob'
      };
    }

    if (num >= 1751 && num <= 1754) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj K3R-N',
        shortModel: 'K3R-N',
        modelKey: 'kt8',
        images: ['/images/fleet/k3rn.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 29.4,
        capacity: 208,
        capacityDetail: '208 osob'
      };
    }

    if (num >= 1201 && num <= 1249) {
      if (heavyCoupledLine) {
        const trailer = num % 2 === 1 ? num + 1 : num - 1;
        return {
          displayLabel: `${num} + ${trailer}`,
          isCoupledEstimated: true,
          model: '2× Tramvaj T6A5 (souprava)',
          shortModel: '2× T6A5',
          modelKey: 't3',
          images: ['/images/fleet/t6a5.webp', '/images/fleet/t6a5.webp'],
          lowFloor: false,
          cardPay: true,
          operator: 'DPMB',
          lengthM: 31.3,
          capacity: 234,
          capacityDetail: '234 osob (2× 117)'
        };
      }
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj T6A5',
        shortModel: 'T6A5',
        modelKey: 't3',
        images: ['/images/fleet/t6a5.webp'],
        lowFloor: false,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 15.6,
        capacity: 117,
        capacityDetail: '117 osob'
      };
    }

    if (num >= 1001 && num <= 1068) {
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj K2',
        shortModel: 'K2',
        modelKey: 'kt8',
        images: ['/images/fleet/k2.webp'],
        lowFloor: false,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 21.5,
        capacity: 157,
        capacityDetail: '157 osob'
      };
    }

    if (num >= 1497 && num <= 1630 && num !== 1601 && num !== 1602 && num !== 1603) {
      if (['1', '3', '12'].includes(lineStr)) {
        return {
          displayLabel: `${num} + 2. vůz`,
          isCoupledEstimated: true,
          model: '2× Tramvaj VARIO LFR.E (souprava)',
          shortModel: '2× VarioLF',
          modelKey: 'variolf2_coupled',
          images: ['/images/fleet/vario_lf1.webp', '/images/fleet/vario_lf1.webp'],
          lowFloor: true,
          cardPay: true,
          operator: 'DPMB',
          lengthM: 32.4,
          capacity: 204,
          capacityDetail: '204 osob (2× 102)'
        };
      }
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj VARIO LFR.E',
        shortModel: 'VarioLF',
        modelKey: 'variolf',
        images: ['/images/fleet/vario_lf1.webp'],
        lowFloor: true,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 16.2,
        capacity: 102,
        capacityDetail: '102 osob'
      };
    }

    if (num >= 1500 && num <= 1699) {
      if (heavyCoupledLine) {
        return {
          displayLabel: `${num} + 2. vůz`,
          isCoupledEstimated: true,
          model: '2× Tramvaj T3 / T3R (souprava)',
          shortModel: '2× T3',
          modelKey: 't3',
          images: ['/images/fleet/t3r.webp', '/images/fleet/t3r.webp'],
          lowFloor: false,
          cardPay: true,
          operator: 'DPMB',
          lengthM: 30.2,
          capacity: 220,
          capacityDetail: '220 osob (2× 110)'
        };
      }
      return {
        displayLabel: `${num}`,
        model: 'Tramvaj T3 / T3R',
        shortModel: 'T3',
        modelKey: 't3',
        images: ['/images/fleet/t3.webp'],
        lowFloor: false,
        cardPay: true,
        operator: 'DPMB',
        lengthM: 15.1,
        capacity: 110,
        capacityDetail: '110 osob'
      };
    }

    return {
      displayLabel: String(label || '?'),
      model: 'Tramvaj DPMB',
      shortModel: 'Šalina',
      modelKey: 'variolf',
      images: ['/images/fleet/vario_lf2.webp'],
      lowFloor: true,
      cardPay: true,
      operator: 'DPMB',
      lengthM: 20.0,
      capacity: 155,
      capacityDetail: '155 osob'
    };
  }

  if (vehicleType === 'trolleybus') {
    let model = 'Trolejbus Škoda 32Tr';
    let capacity = 75;
    let lengthM = 12.0;
    let img = '/images/fleet/32tr.webp';
    if (num >= 3601 && num <= 3648) {
      model = 'Trolejbus 31Tr';
      capacity = 148;
      lengthM = 18.8;
      img = '/images/fleet/tr31.webp';
    } else if (num >= 3649 && num <= 3699) {
      model = 'Trolejbus 27Tr';
      capacity = 132;
      lengthM = 18.0;
      img = '/images/fleet/tr27.webp';
    } else if (num >= 3201 && num <= 3299) {
      model = 'Trolejbus 26Tr';
      capacity = 80;
      lengthM = 12.0;
      img = '/images/fleet/tr26.webp';
    } else if (num >= 3701 && num <= 3750) {
      model = 'Trolejbus SOR TNS';
      capacity = 104;
      lengthM = 12.0;
      img = '/images/fleet/tns.webp';
    }
    return {
      displayLabel: String(label || '?'),
      model,
      shortModel: model.replace('Trolejbus ', ''),
      modelKey: 'trolleybus',
      images: [img],
      lowFloor: true,
      cardPay: true,
      operator: 'DPMB',
      lengthM,
      capacity,
      capacityDetail: `${capacity} osob`
    };
  }

  if (vehicleType === 'train') {
    return {
      displayLabel: String(label || '?'),
      model: 'RegioPanter ČD 640 / 650',
      shortModel: 'RegioPanter',
      modelKey: 'train',
      images: [],
      lowFloor: true,
      cardPay: true,
      operator: 'České dráhy',
      lengthM: 53.0,
      capacity: 147,
      capacityDetail: '147 osob'
    };
  }

  let busModel = 'Autobus Urbanway 12M';
  let operator = 'DPMB';
  let capacity = 103;
  let lengthM = 12.0;
  let busImg = '/images/fleet/urban_diesel.webp';
  if (num >= 2300 && num <= 2499) {
    busModel = 'Autobus URBANWAY 18M CNG';
    capacity = 129;
    lengthM = 17.9;
    busImg = '/images/fleet/urbanway-18m-cng.webp';
  } else if (num >= 2600 && num <= 2699) {
    busModel = 'Autobus Solaris Urbino 18';
    capacity = 165;
    lengthM = 18.0;
    busImg = '/images/fleet/solaris-urbino18.webp';
  } else if (num >= 7000 && num <= 7199) {
    busModel = 'Autobus Crossway Low Entry';
    capacity = 74;
    lengthM = 12.0;
    busImg = '/images/fleet/crossway.webp';
  } else if (num >= 7600 && num <= 7799) {
    busModel = 'Autobus SOR NS';
    capacity = 105;
    lengthM = 12.0;
    busImg = '/images/fleet/sor-ns.webp';
  } else if (num >= 8000 || Number.isNaN(num)) {
    busModel = 'Autobus Crossway LE (IDS JMK)';
    operator = 'IDS JMK';
    capacity = 81;
    lengthM = 12.1;
    busImg = '/images/fleet/crossway-le-2021.webp';
  }
  return {
    displayLabel: String(label || '?'),
    model: busModel,
    shortModel: busModel.replace('Autobus ', '').split(' ').slice(0, 2).join(' '),
    modelKey: 'bus',
    images: [busImg],
    lowFloor: true,
    cardPay: true,
    operator,
    lengthM,
    capacity,
    capacityDetail: `${capacity} osob`
  };
}

module.exports = {
  DPMB_FLEET_IMAGES,
  KNOWN_VARIO_COUPLED,
  KNOWN_EVO2_COUPLED,
  ensureDpmbFleetImages,
  classifyVehicleType,
  resolveLineName,
  resolveVehicleModel
};

const BASE_COUNTRIES = ['All World', 'India', 'USA', 'UK', 'UAE', 'Canada', 'Australia'];

const COUNTRY_STATES = {
  India: [
    'Maharashtra', 'Karnataka', 'Delhi', 'Uttar Pradesh', 'Madhya Pradesh',
    'Gujarat', 'Tamil Nadu', 'Rajasthan', 'West Bengal', 'Kerala',
    'Telangana', 'Andhra Pradesh', 'Punjab', 'Bihar', 'Odisha',
    'Haryana', 'Assam', 'Jharkhand', 'Chhattisgarh', 'Uttarakhand',
    'Himachal Pradesh', 'Goa', 'Jammu & Kashmir'
  ],
  USA: ['California', 'New York', 'Texas', 'Florida', 'Washington', 'Illinois', 'Massachusetts', 'New Jersey', 'Georgia', 'Virginia'],
  UK: ['England', 'Scotland', 'Wales', 'Northern Ireland'],
  UAE: ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Fujairah', 'Ras Al Khaimah', 'Umm Al Quwain'],
  Canada: ['Ontario', 'Quebec', 'British Columbia', 'Alberta', 'Manitoba', 'Saskatchewan'],
  Australia: ['New South Wales', 'Victoria', 'Queensland', 'Western Australia', 'South Australia', 'Tasmania']
};

const STATE_DISTRICTS = {
  Maharashtra: [
    'Kolhapur', 'Pune', 'Satara', 'Sangli', 'Mumbai', 'Thane', 'Nashik',
    'Solapur', 'Nagpur', 'Ahmednagar', 'Chhatrapati Sambhajinagar', 'Ratnagiri',
    'Sindhudurg', 'Raigad', 'Jalgaon', 'Amravati', 'Akola', 'Nanded', 'Latur', 'Beed', 'Palghar'
  ],
  Karnataka: ['Bengaluru Urban', 'Mysuru', 'Belagavi', 'Mangaluru', 'Hubballi-Dharwad', 'Kalaburagi', 'Shivamogga'],
  Delhi: ['New Delhi', 'Central Delhi', 'South Delhi', 'North Delhi', 'East Delhi', 'West Delhi'],
  'Uttar Pradesh': ['Lucknow', 'Varanasi', 'Kanpur Nagar', 'Prayagraj', 'Agra', 'Gautam Buddha Nagar', 'Ghaziabad', 'Gorakhpur'],
  'Madhya Pradesh': ['Bhopal', 'Indore', 'Jabalpur', 'Gwalior', 'Ujjain', 'Sagar'],
  Gujarat: ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Gandhinagar', 'Bhavnagar'],
  'Tamil Nadu': ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Tirunelveli'],
  Rajasthan: ['Jaipur', 'Jodhpur', 'Udaipur', 'Kota', 'Ajmer', 'Bikaner'],
  'West Bengal': ['Kolkata', 'Howrah', 'Darjeeling', 'Siliguri', 'North 24 Parganas'],
  Kerala: ['Thiruvananthapuram', 'Ernakulam', 'Kozhikode', 'Thrissur', 'Kottayam'],
  Telangana: ['Hyderabad', 'Warangal', 'Nizamabad', 'Karimnagar', 'Khammam'],
  'Andhra Pradesh': ['Visakhapatnam', 'Vijayawada', 'Guntur', 'Tirupati', 'Kurnool']
};

const DISTRICT_TALUKAS = {
  Kolhapur: ['Karveer', 'Khanapur', 'Kadegaon', 'Vita', 'Panhala', 'Shahuwadi', 'Hatkanangale', 'Shirol', 'Kagal', 'Gadhinglaj', 'Chandgad', 'Ajra', 'Bhudargad', 'Radhanagari', 'Gaganbawada'],
  Pune: ['Pune City', 'Haveli', 'Baramati', 'Shirur', 'Maval', 'Mulshi', 'Khed', 'Junnar', 'Daund', 'Indapur', 'Bhor', 'Purandar', 'Velhe', 'Ambegaon'],
  Satara: ['Satara', 'Karad', 'Wai', 'Phaltan', 'Koregaon', 'Khatav', 'Man', 'Patan', 'Jaoli', 'Mahabaleshwar', 'Khandala'],
  Sangli: ['Khanapur', 'Miraj', 'Tasgaon', 'Walwa', 'Palus', 'Jat', 'Atpadi', 'Shirala', 'Kadegaon', 'Kavathe Mahankal'],
  Mumbai: ['Mumbai City', 'Andheri', 'Borivali', 'Kurla'],
  Thane: ['Thane', 'Kalyan', 'Bhiwandi', 'Ulhasnagar', 'Ambernath', 'Murbad', 'Shahapur'],
  Nashik: ['Nashik', 'Igatpuri', 'Sinnar', 'Niphad', 'Yeola', 'Malegaon', 'Dindori', 'Baglan', 'Trimbakeshwar'],
  Solapur: ['Solapur North', 'Solapur South', 'Barshi', 'Pandharpur', 'Akkalkot', 'Madha', 'Karmala', 'Malshiras', 'Mangalvedhe', 'Sangola', 'Mohol'],
  Nagpur: ['Nagpur Urban', 'Nagpur Rural', 'Kamptee', 'Hingna', 'Katol', 'Ramtek', 'Umred', 'Savner']
};

const TALUKA_VILLAGES = {
  Karveer: ['Kolhapur', 'Uchgaon', 'Gandhinagar', 'Kalambe Turf Thane', 'Pachgaon', 'Shiroli', 'Shiye', 'Nigave Dumala', 'Nandwal'],
  Kagal: ['Kagal', 'Murgud', 'Kapashi', 'Sangaon', 'Kasaba Sangaon', 'Bidri', 'Hamidwada', 'Bamani'],
  Gadhinglaj: ['Gadhinglaj', 'Nesari', 'Nool', 'Harali', 'Koulage', 'Badgaon', 'Mahagaon'],
  Hatkanangale: ['Ichalkaranji', 'Hatkanangale', 'Vadgaon', 'Peth Vadgaon', 'Kabnoor', 'Korochi', 'Rukadi', 'Hupari', 'Rendal'],
  Shirol: ['Jaysingpur', 'Shirol', 'Kurundwad', 'Narsobawadi', 'Nandani', 'Danoli', 'Dattawad'],
  Panhala: ['Panhala', 'Kodoli', 'Warananagar', 'Kotoli', 'Porle', 'Kale', 'Bajar Bhogaon'],
  Radhanagari: ['Radhanagari', 'Sarawade', 'Solankur', 'Thikpurli', 'Dhamod', 'Rashivade'],
  Bhudargad: ['Gargoti', 'Madilage', 'Pushpanagar', 'Koor', 'Shengaon'],
  Ajra: ['Ajra', 'Uttur', 'Madilge', 'Gawase'],
  Chandgad: ['Chandgad', 'Halkarni', 'Kowad', 'Turukwadi', 'Patne'],
  Shahuwadi: ['Malkapur', 'Bambavade', 'Sarud', 'Amba', 'Bhedasgaon'],
  Gaganbawada: ['Gaganbawada', 'Tisangi', 'Salwan', 'Asalaj'],
  Khanapur: ['Khanapur', 'Vita', 'Balawadi', 'Devrashtre', 'Gardi', 'Karve', 'Bhikawadi', 'Lengre', 'Bhalavani', 'Alsund', 'Pare', 'Renavi'],
  Vita: ['Vita', 'Khanapur', 'Karve', 'Alsund', 'Gardi', 'Pare', 'Renavi', 'Bhalavani'],
  Miraj: ['Sangli', 'Miraj', 'Kupwad', 'Budhgaon', 'Madhavnagar', 'Arag', 'Bedag', 'Mhaisal', 'Kavathe Piran'],
  Tasgaon: ['Tasgaon', 'Savlaj', 'Manerajuri', 'Visapur', 'Nimani', 'Kavathe Ekand', 'Anjani'],
  Walwa: ['Islampur', 'Ashta', 'Kasegaon', 'Nerle', 'Walwa', 'Yelur', 'Borgaon'],
  Palus: ['Palus', 'Kirloskarwadi', 'Kundal', 'Bramhanal', 'Andhali', 'Dudhari'],
  Jat: ['Jat', 'Sankh', 'Umadi', 'Dafalapur', 'Madgyal', 'Bilur'],
  Atpadi: ['Atpadi', 'Dighanchi', 'Kargani', 'Kharsundi', 'Nimbavade'],
  Shirala: ['Shirala', 'Kokrud', 'Charan', 'Sagaon', 'Mangle'],
  Kadegaon: ['Kadegaon', 'Kadepur', 'Wangi', 'Tadsar', 'Sonsal', 'Hingangaon'],
  'Kavathe Mahankal': ['Kavathe Mahankal', 'Dhalgaon', 'Deshing', 'Kuchi', 'Arewadi'],
  Satara: ['Satara', 'Khed', 'Nagthane', 'Limb', 'Sajjangad', 'Parali'],
  Karad: ['Karad', 'Umbraj', 'Malkapur', 'Ogalewadi', 'Masur', 'Kale', 'Shenoli'],
  Wai: ['Wai', 'Bhuinj', 'Dhom', 'Menavali', 'Pachwad'],
  Phaltan: ['Phaltan', 'Sakharwadi', 'Barad', 'Taradgaon', 'Lonand'],
  Koregaon: ['Koregaon', 'Rahimatpur', 'Pusesavali', 'Wathar', 'Deur'],
  Khatav: ['Vaduj', 'Mayani', 'Pusegaon', 'Khatav', 'Aundh'],
  Man: ['Dahiwadi', 'Mhaswad', 'Gondavale', 'Shingnapur'],
  Patan: ['Patan', 'Koynanagar', 'Malharpeth', 'Dhebewadi', 'Marli'],
  Jaoli: ['Medha', 'Kudal', 'Humgaon', 'Bamani'],
  Mahabaleshwar: ['Mahabaleshwar', 'Panchgani', 'Bhilar', 'Metgutad'],
  Khandala: ['Khandala', 'Shirwal', 'Lonand', 'Bavada'],
  'Pune City': ['Pune', 'Shivajinagar', 'Kothrud', 'Hadapsar', 'Baner', 'Aundh', 'Katraj', 'Kharadi', 'Viman Nagar', 'Warje'],
  Haveli: ['Wagholi', 'Loni Kalbhor', 'Uruli Kanchan', 'Khadakwasla', 'Nanded', 'Manjari', 'Phursungi'],
  Baramati: ['Baramati', 'Malegaon', 'Supa', 'Morgaon', 'Someshwarnagar', 'Pandare'],
  Shirur: ['Shirur', 'Ranjangaon', 'Shikrapur', 'Nhavara', 'Talegaon Dhamdhere'],
  Maval: ['Lonavala', 'Talegaon Dabhade', 'Vadgaon Maval', 'Kamshet', 'Dehu Road'],
  Mulshi: ['Paud', 'Pirangut', 'Hinjawadi', 'Lavasa', 'Bhugaon'],
  Khed: ['Rajgurunagar', 'Chakan', 'Alandi', 'Pabal', 'Wada'],
  Junnar: ['Junnar', 'Narayangaon', 'Otur', 'Alephata', 'Lenyadri'],
  Daund: ['Daund', 'Kedgaon', 'Yavat', 'Patas', 'Varvand'],
  Indapur: ['Indapur', 'Bhigwan', 'Nimgaon Ketki', 'Bawada', 'Shelgaon'],
  Bhor: ['Bhor', 'Nasrapur', 'Kikvi', 'Bhatghar'],
  Purandar: ['Saswad', 'Jejuri', 'Nira', 'Valhe'],
  Velhe: ['Velhe', 'Panshet', 'Torna'],
  Ambegaon: ['Manchar', 'Ghodegaon', 'Bhimashankar', 'Peth']
};

function matchKeyInsensitive(record, key) {
  if (!key) return [];
  if (record[key]) return record[key];
  const lower = key.toLowerCase();
  const matched = Object.keys(record).find(k => k.toLowerCase() === lower);
  return matched ? record[matched] : [];
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const rawUrl = String(req.url || '');
  const qs = new URLSearchParams(rawUrl.split('?')[1] || '');
  const q = (k) => String(req.query?.[k] ?? qs.get(k) ?? '').trim();
  const country = q('country');
  const state = q('state');
  const district = q('district');
  const taluka = q('taluka');

  let level = 'country';
  let items = BASE_COUNTRIES;

  if (taluka) {
    level = 'village';
    items = matchKeyInsensitive(TALUKA_VILLAGES, taluka);
  } else if (district) {
    level = 'taluka';
    items = matchKeyInsensitive(DISTRICT_TALUKAS, district);
  } else if (state) {
    level = 'district';
    items = matchKeyInsensitive(STATE_DISTRICTS, state);
  } else if (country && country.toLowerCase() !== 'all world' && country.toLowerCase() !== 'all') {
    level = 'state';
    items = matchKeyInsensitive(COUNTRY_STATES, country);
  }

  return res.status(200).json({
    success: true,
    level,
    country: country || 'All World',
    state,
    district,
    taluka,
    countries: BASE_COUNTRIES,
    items,
    cached: false
  });
}

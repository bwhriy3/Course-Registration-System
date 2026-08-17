require("dotenv").config();
const db = require("./db");

const FACULTY = "Faculty of Engineering";

const SFWE = "Software Engineering";
const CMPE = "Computer Engineering";
const AINE = "Artificial Intelligence Engineering";

function deptLabel(depts) {
  return depts.join(" / ");
}

// Mandatory (core) courses, deduplicated by course code across the three
// engineering curricula. `year` = class year (1-4), derived from the PDF
// curricula's semester number (sem 1-2 -> year 1, 3-4 -> year 2, etc).
// `depts` lists which department(s) the course is a required course for.
const CORE_COURSES = [
  // Year 1
  { code: "MATH121", name: "Calculus-I", desc: "Differential and integral calculus with applications in geometry, physics, and engineering.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Kalkülüs-I"},
  { code: "MATH123", name: "Discrete Mathematics", desc: "Set theory, functions, relations, counting principles, propositional logic, Boolean algebra, graphs and trees.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Ayrık Matematik"},
  { code: "PHYS121", name: "Physics-I", desc: "Mechanics: motion, Newton's laws, work and energy, momentum, rotational kinematics.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Fizik-I"},
  { code: "ENGR101", name: "Information Technology and Applications", desc: "Fundamentals of computing, office productivity tools, networks, cloud computing basics.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Bilgi Teknolojileri ve Uygulamaları"},
  { code: "ENGR103", name: "Computer Programming-I", desc: "Algorithms, pseudo-code, flowcharts, and Python programming fundamentals.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Bilgisayar Programlama-I"},
  { code: "ENGL121", name: "English-I", desc: "Academic English skills.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "İngilizce-I"},
  { code: "TUOG101", name: "Turkish Language-I / Turkish as a Foreign Language-I", desc: "Turkish language fundamentals.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Türk Dili-I / Yabancılar için Türkçe-I"},
  { code: "MATH122", name: "Calculus-II", desc: "Sequences, series, power series, parametric equations, polar coordinates, multivariable functions.", year: 1, depts: [SFWE, CMPE, AINE], prereq: "MATH121" , nameTr: "Kalkülüs-II"},
  { code: "MATH124", name: "Linear Algebra", desc: "Matrices, matrix operations, systems of linear equations, determinants, vector spaces.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Lineer Cebir"},
  { code: "PHYS122", name: "Physics-II", desc: "Electricity and magnetism: charges, fields, potential, current, Kirchhoff's rules.", year: 1, depts: [SFWE, CMPE, AINE], prereq: "PHYS121" , nameTr: "Fizik-II"},
  { code: "ENGR104", name: "Computer Programming-II", desc: "Structured and modular programming in C: arrays, structures, pointers, recursion, file processing.", year: 1, depts: [SFWE, CMPE, AINE], prereq: "ENGR103" , nameTr: "Bilgisayar Programlama-II"},
  { code: "ENGL122", name: "English-II", desc: "Academic English skills, continued.", year: 1, depts: [SFWE, CMPE, AINE], prereq: "ENGL121" , nameTr: "İngilizce-II"},
  { code: "TARH101", name: "Ataturk's Principles and History of Turkish Reforms-I", desc: "History of the Turkish Republic and Ataturk's reforms.", year: 1, depts: [SFWE, CMPE, AINE] , nameTr: "Atatürk İlkeleri ve İnkılap Tarihi-I"},
  { code: "TUOG102", name: "Turkish Language-II / Turkish as a Foreign Language-II", desc: "Turkish language fundamentals, continued.", year: 1, depts: [SFWE, CMPE, AINE], prereq: "TUOG101" , nameTr: "Türk Dili-II / Yabancılar için Türkçe-II"},

  // Year 2
  { code: "ELEE211", name: "Digital Logic Design", desc: "Boolean algebra, logic gates, truth tables, Karnaugh maps, combinational circuit design.", year: 2, depts: [SFWE, CMPE, AINE] , nameTr: "Sayısal Mantık Tasarımı"},
  { code: "ELEE231", name: "Circuit Theory-I", desc: "Circuit fundamentals: Kirchhoff's laws, Thevenin/Norton theorems, RL/RC circuits.", year: 2, depts: [SFWE, CMPE] , nameTr: "Devre Teorisi-I"},
  { code: "CMPE215", name: "Algorithms and Data Structures", desc: "Stacks, queues, linked lists, trees; C/C++ implementations.", year: 2, depts: [SFWE, CMPE, AINE], prereq: "ENGR104" , nameTr: "Algoritmalar ve Veri Yapıları"},
  { code: "MATH225", name: "Differential Equations", desc: "First and higher-order ordinary differential equations, Laplace transforms.", year: 2, depts: [SFWE, CMPE, AINE], prereq: "MATH122" , nameTr: "Diferansiyel Denklemler"},
  { code: "TARH102", name: "Ataturk's Principles and History of Turkish Reforms-II", desc: "History of the Turkish Republic and Ataturk's reforms, continued.", year: 2, depts: [SFWE, CMPE, AINE], prereq: "TARH101" , nameTr: "Atatürk İlkeleri ve İnkılap Tarihi-II"},
  { code: "AINE201", name: "Fundamentals of Artificial Intelligence", desc: "Core AI concepts: supervised/unsupervised learning, neural networks, TensorFlow/PyTorch basics.", year: 2, depts: [AINE] , nameTr: "Yapay Zekaya Giriş"},
  { code: "STAT226", name: "Probability and Statistics", desc: "Random variables, probability distributions, sampling, Central Limit Theorem.", year: 2, depts: [SFWE, CMPE, AINE] , nameTr: "Olasılık ve İstatistik"},
  { code: "CMPE216", name: "Object Oriented Programming", desc: "OOP fundamentals: classes, objects, encapsulation, inheritance, polymorphism.", year: 2, depts: [SFWE, CMPE, AINE], prereq: "ENGR104" , nameTr: "Nesne Yönelimli Programlama"},
  { code: "CMPE232", name: "Operating Systems", desc: "Process scheduling, deadlock, memory management, file systems, Linux internals.", year: 2, depts: [SFWE, CMPE], prereq: "CMPE216" , nameTr: "İşletim Sistemleri"},
  { code: "CMPE252", name: "Analysis of Algorithms", desc: "Runtime analysis, divide and conquer, dynamic programming, greedy and graph algorithms.", year: 2, depts: [SFWE, CMPE, AINE], prereq: "CMPE215" , nameTr: "Algoritma Analizi"},
  { code: "ENGR215", name: "Research Methods for Engineering and Architecture", desc: "Quantitative and qualitative research methods and ethical research practice.", year: 2, depts: [SFWE, CMPE, AINE] , nameTr: "Mühendislik ve Mimarlık için Araştırma Yöntemleri"},
  { code: "OHSA206", name: "Occupational Health and Safety", desc: "Workplace safety and health management principles.", year: 2, depts: [SFWE, CMPE, AINE] , nameTr: "İş Sağlığı ve Güvenliği"},
  { code: "AINE204", name: "Artificial Intelligence Tools", desc: "Programming languages, data structures, and tools for AI and data analytics.", year: 2, depts: [AINE] , nameTr: "Yapay Zeka Araçları"},

  // Year 3
  { code: "CMPE321", name: "Microprocessors", desc: "Intel 80x86 architecture, assembly programming, I/O device programming.", year: 3, depts: [SFWE, CMPE, AINE] , nameTr: "Mikroişlemciler"},
  { code: "CMPE341", name: "Database Systems", desc: "Data modeling, normalization, SQL, entity-relationship diagrams.", year: 3, depts: [SFWE, CMPE, AINE] , nameTr: "Veritabanı Sistemleri"},
  { code: "SFWE343", name: "Software Analysis and Design", desc: "Software process models, UML, requirements, database design, risk analysis.", year: 3, depts: [SFWE, CMPE, AINE], prereq: "CMPE215" , nameTr: "Yazılım Analizi ve Tasarımı"},
  { code: "SFWE315", name: "Visual Programming", desc: "Event-driven programming with Visual C#, HCI fundamentals.", year: 3, depts: [SFWE] , nameTr: "Görsel Programlama"},
  { code: "ELEE341", name: "Electronics-I", desc: "Op-amps, diodes, transistors, biasing, MOSFETs.", year: 3, depts: [CMPE] , nameTr: "Elektronik-I"},
  { code: "AINE301", name: "Basic Search Methods", desc: "Informed search, A*, heuristics, hill climbing, genetic algorithms.", year: 3, depts: [AINE] , nameTr: "Temel Arama Yöntemleri"},
  { code: "MATH328", name: "Numerical Analysis", desc: "Numerical solutions of linear/nonlinear equations, interpolation, numerical integration.", year: 3, depts: [SFWE, CMPE] , nameTr: "Sayısal Analiz"},
  { code: "CMPE324", name: "Computer Architecture", desc: "Internal computer components, ALU, memory organization, system organization.", year: 3, depts: [CMPE] , nameTr: "Bilgisayar Mimarisi"},
  { code: "CMPE322", name: "Data Communication and Computer Networks", desc: "Network structures, protocols, OSI model, switching, LAN/MAN/WAN.", year: 3, depts: [CMPE] , nameTr: "Veri İletişimi ve Bilgisayar Ağları"},
  { code: "SFWE344", name: "Software Project Management", desc: "SDLC, Waterfall, Agile, project estimation and risk management.", year: 3, depts: [SFWE] , nameTr: "Yazılım Proje Yönetimi"},
  { code: "AINE312", name: "Data Science", desc: "Data wrangling, visualization, supervised/unsupervised learning, dimensionality reduction.", year: 3, depts: [AINE], prereq: "AINE204" , nameTr: "Veri Bilimi"},
  { code: "AINE332", name: "Deep Neural Networks", desc: "Perceptrons, backpropagation, regularization, convolutional networks.", year: 3, depts: [AINE], prereq: "AINE201" , nameTr: "Derin Sinir Ağları"},
  { code: "AINE334", name: "Knowledge Representation and Reasoning", desc: "Propositional/first-order logic, ontologies, forward/backward chaining.", year: 3, depts: [AINE] , nameTr: "Bilgi Gösterimi ve Muhakeme"},

  // Year 4
  { code: "SFWE403", name: "Summer Training (Software Engineering)", desc: "30-day industry internship for Software Engineering students.", year: 4, depts: [SFWE] , nameTr: "Yaz Stajı (Yazılım Mühendisliği)"},
  { code: "CMPE403", name: "Summer Training (Computer Engineering)", desc: "30-day industry internship for Computer Engineering students.", year: 4, depts: [CMPE] , nameTr: "Yaz Stajı (Bilgisayar Mühendisliği)"},
  { code: "AINE403", name: "Summer Training (Artificial Intelligence Engineering)", desc: "40-day industry internship for AI Engineering students.", year: 4, depts: [AINE] , nameTr: "Yaz Stajı (Yapay Zeka Mühendisliği)"},
  { code: "ENGR401", name: "Engineering Design-I", desc: "Capstone project: problem formulation, technical surveys, preliminary design documentation.", year: 4, depts: [SFWE, CMPE, AINE] , nameTr: "Mühendislik Tasarımı-I"},
  { code: "SFWE415", name: "Software Architecture", desc: "Software architectural designs, patterns, views, microservices and cloud-based applications.", year: 4, depts: [SFWE] , nameTr: "Yazılım Mimarisi"},
  { code: "CMPE421", name: "Programming Languages", desc: "Syntax, semantics, paradigms, concurrency, exception handling in programming languages.", year: 4, depts: [CMPE] , nameTr: "Programlama Dilleri"},
  { code: "AINE413", name: "Machine Learning", desc: "Regression, classification, Bayesian inference, SVMs, clustering, neural networks.", year: 4, depts: [AINE] , nameTr: "Makine Öğrenmesi"},
  { code: "ENGR402", name: "Engineering Design-II", desc: "Capstone project: detailed design, implementation, testing, and final report.", year: 4, depts: [SFWE, CMPE, AINE] , nameTr: "Mühendislik Tasarımı-II"},
  { code: "ENGR404", name: "Engineering Attributes and Ethics", desc: "Professionalism, ethics, project management, sustainability, risk management.", year: 4, depts: [SFWE, CMPE, AINE] , nameTr: "Mühendislik Nitelikleri ve Etik"},
  { code: "SFWE411", name: "Software Validation and Testing", desc: "White box, black box, integration, regression, and acceptance testing.", year: 4, depts: [SFWE], prereq: "SFWE343" , nameTr: "Yazılım Doğrulama ve Test"},
];

// Elective courses (Area/Faculty Elective). Not tied to a fixed year since they
// can be opened in different terms — shown in a separate "Seçmeli Dersler"
// section rather than grouped under a class year.
const ELECTIVE_COURSES = [
  { code: "SFWE316", name: "Internet and Web Programming", desc: "HTML, CSS, JavaScript, Ajax, PHP, and SQL for web development.", depts: [SFWE, AINE] , nameTr: "İnternet ve Web Programlama"},
  { code: "SFWE434", name: "Cryptography", desc: "Symmetric/asymmetric cryptography, DES, AES, RSA.", depts: [SFWE] , nameTr: "Kriptografi"},
  { code: "SFWE412", name: "Software Quality Assurance", desc: "SQA principles, test case design, testing plans and management.", depts: [SFWE, CMPE, AINE] , nameTr: "Yazılım Kalite Güvencesi"},
  { code: "SFWE422", name: "Mobile Application Development", desc: "Mobile platform architectures, native and cross-platform development.", depts: [SFWE] , nameTr: "Mobil Uygulama Geliştirme"},
  { code: "SFWE431", name: "Human-Computer Interaction", desc: "Cognitive principles, usability, user experience, interaction design.", depts: [SFWE, AINE] , nameTr: "İnsan-Bilgisayar Etkileşimi"},
  { code: "SFWE441", name: "Advance Database", desc: "Advanced SQL, transaction management, NoSQL, big data storage.", depts: [SFWE] , nameTr: "İleri Veritabanı"},
  { code: "SFWE442", name: "Object-Oriented Programming Language and Systems", desc: "Abstraction, encapsulation, inheritance, polymorphism, design patterns.", depts: [SFWE] , nameTr: "Nesne Yönelimli Programlama Dili ve Sistemleri"},
  { code: "SFWE445", name: "Rapid Application Development", desc: "Iterative development, prototyping, low-code/no-code platforms.", depts: [SFWE] , nameTr: "Hızlı Uygulama Geliştirme"},
  { code: "SFWE451", name: "Information Retrieval", desc: "Text preprocessing, indexing, retrieval models, relevance ranking.", depts: [SFWE] , nameTr: "Bilgi Erişimi"},
  { code: "SFWE467", name: "Data Mining", desc: "Data preprocessing, classification, clustering, association rule mining.", depts: [SFWE] , nameTr: "Veri Madenciliği"},
  { code: "SFWE475", name: "Advanced Web Programming", desc: "jQuery, Bootstrap, React.js, Node.js for dynamic web applications.", depts: [SFWE] , nameTr: "İleri Web Programlama"},
  { code: "SFWE472", name: "Computer Graphics", desc: "Geometric modeling, transformations, rasterization, shading, texture mapping.", depts: [SFWE] , nameTr: "Bilgisayar Grafikleri"},
  { code: "SFWE474", name: "Introduction to Parallel Computing", desc: "Parallel architectures, concurrency models, shared/distributed-memory paradigms.", depts: [SFWE] , nameTr: "Paralel Hesaplamaya Giriş"},
  { code: "CMPE431", name: "Advanced Computer Networks", desc: "Internet protocols, routing, peer-to-peer networks, network security.", depts: [SFWE, CMPE] , nameTr: "İleri Bilgisayar Ağları"},
  { code: "CMPE432", name: "Wireless Communication Networks", desc: "Wireless channel models, fading, multiple-antenna and MIMO systems.", depts: [SFWE, CMPE] , nameTr: "Kablosuz İletişim Ağları"},
  { code: "CMPE433", name: "Wireless Sensor Networks", desc: "Data aggregation, localization, routing in wireless sensor networks.", depts: [SFWE, CMPE] , nameTr: "Kablosuz Algılayıcı Ağları"},
  { code: "CMPE461", name: "Computing Systems", desc: "Abstraction layers and communication mechanisms in modern computer systems.", depts: [SFWE, CMPE] , nameTr: "Hesaplama Sistemleri"},
  { code: "CMPE463", name: "Cloud Computing", desc: "Cloud abstraction, virtualization, storage services, ML in the cloud.", depts: [SFWE, CMPE, AINE] , nameTr: "Bulut Bilişim"},
  { code: "CMPE464", name: "Artificial Intelligence", desc: "Knowledge representation, intelligent agents, problem solving and learning.", depts: [SFWE, CMPE] , nameTr: "Yapay Zeka"},
  { code: "CMPE465", name: "Neural Networks", desc: "Associative memory, Hopfield networks, single/multi-layer perceptrons.", depts: [SFWE, CMPE] , nameTr: "Sinir Ağları"},
  { code: "CMPE466", name: "Expert Systems", desc: "Intelligent agent principles, knowledge and reasoning, expert system design.", depts: [SFWE, CMPE] , nameTr: "Uzman Sistemler"},
  { code: "CMPE474", name: "Introduction to Parallel Computing", desc: "Parallel programming for multi-core and distributed systems.", depts: [CMPE, AINE] , nameTr: "Paralel Hesaplamaya Giriş"},
  { code: "CMPE475", name: "Artificial Intelligence Tools", desc: "MLflow: experiment tracking, model registry, artifact management.", depts: [CMPE] , nameTr: "Yapay Zeka Araçları"},
  { code: "CMPE476", name: "Digital Forensics and Investigations", desc: "Digital forensics tools, data acquisition, mobile/cloud forensics.", depts: [CMPE] , nameTr: "Dijital Adli Bilişim ve Soruşturma"},
  { code: "CMPE455", name: "Modern Programming Platforms", desc: "GUIs, multithreading, exception handling, database integration.", depts: [CMPE] , nameTr: "Modern Programlama Platformları"},
  { code: "CMPE462", name: "Service-Oriented Computing", desc: "Web service concepts, semantics, RDF/OWL, decentralized service systems.", depts: [CMPE] , nameTr: "Servis Odaklı Hesaplama"},
  { code: "CMPE422", name: "Real-Time Systems", desc: "Real-time architecture, concurrent programming, real-time scheduling.", depts: [CMPE] , nameTr: "Gerçek Zamanlı Sistemler"},
  { code: "CMPE434", name: "Information and Network Security", desc: "Information security management, incident response, digital forensics.", depts: [CMPE] , nameTr: "Bilgi ve Ağ Güvenliği"},
  { code: "ELEE426", name: "Embedded Systems", desc: "Embedded hardware, RTOS, IoT system design, testing strategies.", depts: [CMPE, AINE] , nameTr: "Gömülü Sistemler"},
  { code: "CHEM121", name: "Chemistry", desc: "Atomic theory, periodic table, chemical formulas, thermodynamics.", depts: [SFWE, CMPE] , nameTr: "Kimya"},
  { code: "MATH228", name: "Engineering Mathematics", desc: "Complex variables, analytic functions, Cauchy integral theorem.", depts: [SFWE, CMPE] , nameTr: "Mühendislik Matematiği"},
  { code: "ELEE331", name: "Signals and Systems", desc: "LTI systems, convolution, Fourier and Z-transform representation.", depts: [SFWE, CMPE, AINE] , nameTr: "Sinyaller ve Sistemler"},
  { code: "ELEE362", name: "Communication Systems", desc: "Sampling, PAM, PCM, line codes, analog and binary modulation.", depts: [SFWE, CMPE] , nameTr: "Haberleşme Sistemleri"},
  { code: "ELEE431", name: "Digital Signal Processing", desc: "Z-transform, FIR/IIR filter design, digital filtering.", depts: [SFWE, CMPE] , nameTr: "Sayısal Sinyal İşleme"},
  { code: "MATH328E", name: "Numerical Analysis (Elective)", desc: "Numerical solutions of equations, matrix factorization, interpolation.", depts: [AINE] , nameTr: "Sayısal Analiz (Seçmeli)"},
  { code: "AINE471", name: "Introduction to Data Analysis", desc: "Statistical methods, database technologies, data mining foundations.", depts: [AINE] , nameTr: "Veri Analizine Giriş"},
  { code: "AINE481", name: "Ethics of Artificial Intelligence", desc: "Fairness, transparency, accountability, algorithmic bias mitigation.", depts: [AINE] , nameTr: "Yapay Zeka Etiği"},
  { code: "AINE421", name: "Fundamentals of Computer Vision", desc: "Image formation, feature detection, object recognition, deep learning approaches.", depts: [AINE] , nameTr: "Bilgisayarlı Görüye Giriş"},
  { code: "AINE431", name: "Expert Systems", desc: "Intelligent agent principles, rule-based systems, problem-oriented languages.", depts: [AINE] , nameTr: "Uzman Sistemler"},
  { code: "AINE441", name: "Neural Computation", desc: "Neural network architectures, training algorithms, optimization techniques.", depts: [AINE] , nameTr: "Sinirsel Hesaplama"},
  { code: "AINE451", name: "AI in Security", desc: "Anomaly detection, threat intelligence, adversarial attacks on AI systems.", depts: [AINE] , nameTr: "Güvenlikte Yapay Zeka"},
  { code: "AINE461", name: "Robotics and AI", desc: "Robotic perception, motion planning, machine learning for robot decision-making.", depts: [AINE] , nameTr: "Robotik ve Yapay Zeka"},
  { code: "ELEE474", name: "Digital Image Processing", desc: "Spatial/frequency domain filtering, image enhancement, restoration, segmentation.", depts: [AINE] , nameTr: "Sayısal Görüntü İşleme"},
  { code: "ELEE435", name: "Introduction to Robotics", desc: "Robot control fundamentals, sensors, agent function design.", depts: [AINE] , nameTr: "Robotiğe Giriş"},
  { code: "ELEE434", name: "Digital Control Systems", desc: "Digital control theory and system design.", depts: [AINE] , nameTr: "Sayısal Kontrol Sistemleri"},
  { code: "ELEE442", name: "Power Electronics", desc: "Power conversion circuits and electronics.", depts: [AINE] , nameTr: "Güç Elektroniği"},
  { code: "ELEE451", name: "Microwave Theory", desc: "Microwave circuits and transmission theory.", depts: [AINE] , nameTr: "Mikrodalga Teorisi"},
  { code: "ELEE461", name: "Communications Systems II", desc: "Advanced communication systems theory.", depts: [AINE] , nameTr: "Haberleşme Sistemleri II"},
  { code: "ELEE462", name: "Wireless Communications", desc: "Wireless communication system design.", depts: [AINE] , nameTr: "Kablosuz Haberleşme"},
  { code: "ELEE463", name: "Information Theory", desc: "Information theory and coding fundamentals.", depts: [AINE] , nameTr: "Enformasyon Teorisi"},
  { code: "ELEE471", name: "High Voltage Techniques", desc: "High voltage engineering techniques.", depts: [AINE] , nameTr: "Yüksek Gerilim Teknikleri"},
  { code: "CVLE102", name: "Engineering Drawing", desc: "Technical/engineering drawing fundamentals.", depts: [AINE] , nameTr: "Teknik Resim"},
];

const courses = [];
for (const c of CORE_COURSES) {
  courses.push({
    code: c.code,
    name: `${c.code} - ${c.name}`,
    nameTr: `${c.code} - ${c.nameTr}`,
    description: c.desc,
    department: deptLabel(c.depts),
    year: c.year,
    is_elective: 0,
    capacity: 30,
    prerequisite_code: c.prereq || null,
  });
}
for (const c of ELECTIVE_COURSES) {
  courses.push({
    code: c.code,
    name: `${c.code} - ${c.name}`,
    nameTr: `${c.code} - ${c.nameTr}`,
    description: c.desc,
    department: deptLabel(c.depts),
    year: null,
    is_elective: 1,
    capacity: 25,
    prerequisite_code: c.prereq || null,
  });
}

const insert = db.prepare(
  "INSERT INTO courses (code, name, name_tr, description, faculty, department, year, is_elective, capacity, enrolled_count, prerequisite_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)"
);

const existingCount = db.prepare("SELECT COUNT(*) AS count FROM courses").get().count;
if (existingCount === 0) {
  const insertMany = db.transaction((rows) => {
    for (const row of rows) {
      insert.run(
        row.code,
        row.name,
        row.nameTr,
        row.description,
        FACULTY,
        row.department,
        row.year,
        row.is_elective,
        row.capacity,
        row.prerequisite_code
      );
    }
  });
  insertMany(courses);
  console.log(`Seeded ${courses.length} courses`);
}

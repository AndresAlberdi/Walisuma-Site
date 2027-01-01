/**
 * Contenido editorial migrado de walisuma.bo (páginas de WordPress/WPBakery).
 * Los textos se conservan; se corrigió la errata «Caludio» de la dirección.
 */

export const CONTACTO = {
  direccion: "Calle Claudio Aliaga 1231, San Miguel",
  ciudad: "La Paz, Bolivia",
  telefonos: ["2 2145704", "76767529"],
  /** Número de WhatsApp de Walisuma, atendido por el asistente de NovuChat. */
  whatsapp: "59176767529",
  correoProductores: "prodriguez@walisuma.org",
  horarios: ["Lun.–Vier.: 10:00–20:00", "Sáb.: 10:30–19:00"],
  giftShop: "Muy pronto en calle 15 de Calacoto, La Paz",
  facebook: "https://www.facebook.com/walisuma.org",
  /** Pendiente: URL oficial por confirmar con Walisuma. Vacía, no se muestra. */
  instagram: "",
  /**
   * Identificación legal, tal como figura en la Matrícula de Comercio (SEPREC) y en el NIT.
   * Meta coteja estos datos con los documentos de la verificación de la empresa: deben
   * coincidir letra por letra. Pendientes de confirmar por Walisuma; vacíos, no se muestran.
   */
  razonSocial: "",
  nit: "",
  /** Correo para consultas de privacidad y solicitudes de eliminación. Vacío: se usa el formulario de contacto. */
  correoPrivacidad: "",
};

export const NAVEGACION = [
  { href: "/", etiqueta: "Inicio" },
  { href: "/tienda/", etiqueta: "Tienda", categorias: true },
  { href: "/nosotros/", etiqueta: "Nosotros" },
  {
    href: "/materiales/",
    etiqueta: "Materiales",
    hijos: [
      { href: "/portfolio-item/camelidos/", etiqueta: "Camélidos" },
      { href: "/portfolio-item/cueros/", etiqueta: "Cueros" },
      { href: "/portfolio-item/otros/", etiqueta: "Otros" },
    ],
  },
  { href: "/contactenos/", etiqueta: "Contáctenos" },
] as const;

export const SLIDES = [
  { imagen: "/media/sitio/slider-1.jpg", titulo: "Productos bolivianos high-end" },
  { imagen: "/media/sitio/slider-2.jpg", titulo: "Tradición que se viste" },
  { imagen: "/media/sitio/slider-3.jpg", titulo: "Hecho a mano en Bolivia" },
  { imagen: "/media/sitio/slider-4.jpg", titulo: "Lo mejor de Bolivia" },
];

export const INICIO = {
  intro:
    "Walisuma es una propuesta en la que tradición, historia y materiales bolivianos, se funden con extraordinaria originalidad. Encuentra lo mejor de Bolivia.",
  tesoro: {
    titulo: "Casi un tesoro",
    texto:
      "Productos únicos, diseñados y elaborados con gran detalle y calidad. Usando materiales nobles, trabajados a mano convirtiéndose en un objeto exclusivo.",
  },
  ruta: { titulo: "La ruta Walisuma", subtitulo: "Un mundo de nuevos valores" },
  atmosfera: { titulo: "Atmósfera moderna", subtitulo: "Lo mejor que tenemos" },
  productores: {
    titulo: "¿Quieres ser parte de la oferta de Walisuma?",
    texto:
      "Si eres productor boliviano y consideras que tus productos son de alta calidad, son originales propios de la región, o las técnicas que utilizas son originales, o en tu diseño se refleja nuestra identidad, contáctanos.",
  },
};

export const NOSOTROS = {
  creemos: [
    "Walisuma es una palabra compuesta en Aymara que quiere decir: «Lo mejor de lo mejor».",
    "Es una propuesta en la que tradición, historia y materiales bolivianos se funden con extraordinaria originalidad. Promovemos a los mejores productores de nuestro país, seleccionando cuidadosamente sus mejores productos y también diseñando piezas exclusivas que aportan al mercado Highend con una propuesta original y vida propia que, a flor de piel, transmite la cultura de un país que hoy emerge como uno de los destinos favoritos en el mundo.",
    "Orgullosos de nuestra identidad y de preservarla en el tiempo entre tanta diversidad, te invitamos a probarla a través de nuestra artesanía y así llevarte un pedazo de Bolivia contigo.",
  ],
  historia: [
    "Walisuma nace de identificar una realidad donde, por una parte, están los productores, a quienes se les dificulta promocionar sus marcas y comercializar sus productos, sobre todo fuera del país. Y por otra parte, se identifica una oportunidad en el mundo, donde productos únicos, originales, exclusivos y de alto valor (ya sea por sus materiales, técnicas ancestrales se distinguen con una alta calidad) son apreciados por mercados emergentes denominados High-end. Hoy, la marca también es bien acogida por otro nicho de mercado denominado Slow Fashion.",
    "Este vehículo, no sólo es un canal de comercialización sino un catalizador positivo para más de 70 organizaciones productivas (que representan a más de 3,000 productores en todo Bolivia); las cuales, por las intervenciones de Walisuma, fortalecen sus capacidades productivas, de mercadeo, administrativas y de liderazgo para poder expandir su producción y generar mayores fuentes de empleo y mejores ingresos.",
    "Dentro de los valores que distinguen a Walisuma, están la alta excelencia, transparencia, empatía, respeto por el medio ambiente, la preocupación por una remuneración justa a los productores, el cuidado con los animales de donde obtienen la materia prima y el uso sostenible de los recursos; buscando conservar -de cierta manera- tradiciones, técnicas, diseños y colores; todos tan propios y naturales.",
  ],
  alma:
    "Walisuma es la gracia que convierte lo cotidiano en memorable; son productos únicos creados en Bolivia. Es una mirada hacia nosotros – nuestra riqueza natural y cultural – y principalmente hacia nuestra capacidad de transformar esa riqueza en obras de extraordinaria belleza. En ellas se conjugan de manera armónica elementos únicos, conservados, cultivados, tratados, diseñados y elaborados con un profundo sentimiento de gratitud y amor hacia nuestra tierra, rescatando los conocimientos y saberes transmitidos por nuestros antepasados.",
};

export interface SeccionMaterial {
  titulo: string;
  imagen?: string;
  parrafos: string[];
}

export interface Cuidados {
  titulo: string;
  subtitulo: string;
  imagen?: string;
  items: { titulo: string; texto: string }[];
}

export interface Material {
  slug: string;
  nombre: string;
  portada: string;
  resumen: string;
  secciones: { material: SeccionMaterial; cuidados?: Cuidados }[];
}

export const MATERIALES: Material[] = [
  {
    slug: "camelidos",
    nombre: "Camélidos",
    portada: "/media/sitio/materiales-camelidos.jpg",
    resumen: "Vicuña, llama y alpaca: las fibras más finas de los Andes.",
    secciones: [
      {
        material: {
          titulo: "Vicuña",
          imagen: "/media/sitio/camelidos-vicuna.jpg",
          parrafos: [
            "La vicuña es un hermoso animal salvaje que habita en el altiplano Sudamericano. Estuvo a punto de extinguirse, pero desde 1969 se lleva a cabo un estricto trabajo de conservación con el que están comprometidos Perú, Bolivia, Argentina y Chile.",
            "El pelo de vicuña es bastante apreciado por su calidez: las fibras tienen escamas que al hilarlas se entrelazan y aíslan el aire. Esta fibra mide entre 12 y 14 micrones de diámetro. Catalogándola como la fibra animal más fina y cara del mundo.",
          ],
        },
      },
      {
        material: {
          titulo: "Llama",
          imagen: "/media/sitio/camelidos-llama.jpg",
          parrafos: [
            "Las propiedades que más resaltamos del pelo de la llama es que es liviano y térmico. No produce estática y es ignífugo; ofrece confort en cuanto a la humedad. No contiene lanolina (aceite que se encuentra en la lana de oveja), por lo que no es grasoso y es hipoalergénico (las personas sólo tienen alergia a la lanolina).",
            "La fibra de la llama produce diferentes tipos de fibras, entre gruesas y delgadas; su grosor varía entre 20 y 40 micrones. Por ello, el vellón es clasificado (en función a diferentes partes del cuerpo) y descerdado (proceso donde se quita el pelo grueso), de esa forma se obtiene una buena proporción de fibras finas. La producción de pelo, promedio por llama por año, es de 1 kg aprox.; de esto se seleccionan unos 300 grs de alta calidad.",
          ],
        },
      },
      {
        material: {
          titulo: "Alpaca",
          imagen: "/media/sitio/camelidos-alpaca.jpg",
          parrafos: [
            "Las alpacas son animales propios de Los Andes, cuyo pelo hoy en día es más cotizado que el cashmere, por sus sorprendentes propiedades. Es casi 8 veces más abrigada y 3 veces más resistente que la lana de oveja.",
            "Las fibras de alpaca son clasificadas manualmente de acuerdo a su finura en calidades como Royal Alpaca (menos de 19 micrones), Baby Alpaca (22,5), Alpaca Super Fina (25,5). La calidad Baby, no necesariamente proviene de animales bebés, puede provenir de un adulto extremadamente fino. También es importante saber que las Alpacas son esquiladas o rasuradas, no es necesario matar al animal para conseguir su lana, ya que además son animales domesticables, y su cuidado es más amigable al medio ambiente que las cabras de chamira.",
          ],
        },
        cuidados: {
          titulo: "Cuidados",
          subtitulo: "para las fibras de camélidos",
          imagen: "/media/sitio/camelidos-cuidados.jpg",
          items: [
            { titulo: "Prevenir polillas", texto: "Es recomendable mantener prendas de este tipo de fibra en un armario limpio junto con varios bloques de cedro, o bolsas de tela que contengan clavos de olor, lo que ayudará a mantener alejadas a las polillas, sin darle el olor desagradable de la naftalina. También es aconsejable airear este tipo de prendas al aire libre, preferiblemente en días helados, ya que las polillas no pueden sobrevivir en el frío." },
            { titulo: "Ventilar a menudo", texto: "En caso de encontrar polillas en uno de sus tejidos, simplemente puedes colocarlos en una bolsa de plástico dentro del congelador durante 24 horas, mientras limpias tu armario a fondo y rocías tu habitación con repelente de polilla. Las fibras de lana natural son autolimpiables, se pueden ventilar y a menudo es suficiente para darle un nuevo comienzo." },
            { titulo: "Secar del revés y plano", texto: "Es importante saber que las fibras naturales son especialmente sensibles a las altas temperaturas y cualquier cambio en la temperatura del agua. Si su lavadora tiene un ciclo de lana suave, puede proceder con éste, colocando del revés la prenda. Sin embargo, es preferible lavar a mano los artículos y secarlos en una superficie plana, para que al colgarlos y con el peso del agua no se estiren." },
            { titulo: "Limpiar en seco", texto: "Evitar el uso de secadoras, ya que cualquier temperatura alta, desde un secador o incluso una plancha, podría dañar las fibras y desgastar el diseño antes de tiempo. Es recomendable usar jabones especiales para lana, de no encontrarlos en el mercado, lo más recomendable es el champú para el cabello. Si no es posible lavar a mano, limpieza en seco." },
          ],
        },
      },
    ],
  },
  {
    slug: "cueros",
    nombre: "Cueros",
    portada: "/media/sitio/materiales-cueros.jpg",
    resumen: "Llama, oveja y cocodrilo de criaderos certificados.",
    secciones: [
      {
        material: {
          titulo: "Llama",
          imagen: "/media/sitio/cueros-llama.png",
          parrafos: [
            "El cuero de llama proviene de una capa de tejidos que recubre a estos animales y que tiene propiedades de resistencia y flexibilidad bastante apropiadas para su posterior manipulación.",
            "El cuero de llama es caracterizado por ser: «liviano, fresco y duradero». La llama es una especie animal única en Bolivia y Latinoamérica, proviene de las tierras más altas de las montañas andinas. El aprovechamiento del cuero y el pelo de la llama se da porque también se comercializa la carne de llama.",
            "Para obtener un producto duradero, el lavado del cuero de llama es en base a jabón y agua. Es recomendable humedecer un trapo en esta mezcla y pasar por el cuero, de tal modo mantener un producto de primera calidad durante años.",
          ],
        },
      },
      {
        material: {
          titulo: "Oveja",
          imagen: "/media/sitio/cueros-oveja.png",
          parrafos: [
            "En el pasado el cuero de oveja formaba parte del escenario de las casas brindando abrigo y comodidad. En la actualidad vuelven a estar vigentes, en particular como objeto estético brindando distinción y calidez.",
            "El cuero de oveja boliviano es muy cotizado por su limpieza y su diseño. Además, se trata de un cuero de piel elástica, fina, suave y con poco brillo.",
          ],
        },
      },
      {
        material: {
          titulo: "Cocodrilo",
          imagen: "/media/sitio/cueros-cocodrilo.png",
          parrafos: [
            "Las pieles de cocodrilo proporcionan un material natural para fabricar artículos de cuero durable, resistente y lujoso para la industria de la moda.",
            "En Bolivia existen 5 tipos de Lagarto, pero sólo una especie es aprovechable: el lagarto o Caimán Yacaré; ya que se ha podido estudiar y percatar que la misma, vive en grupos y se reproducen rápidamente; de las demás especies no se tiene un registro que permita autorizar su aprovechamiento tanto para carne como para cuero.",
            "El cuero de lagarto utilizado por nuestros productores Walisuma proviene de criaderos certificados por el Programa Nacional de Conservación y Aprovechamiento Sostenible del Caimán y Yacaré, del Ministerio de Medio Ambiente.",
          ],
        },
        cuidados: {
          titulo: "Cuidados",
          subtitulo: "para los productos en cuero",
          imagen: "/media/sitio/cueros-cuidados.jpg",
          items: [
            { titulo: "No exponer al agua", texto: "No exponer al agua el producto, si esto ocurre, secar a temperatura ambiente, nunca secarlo con calor o exponer al sol." },
            { titulo: "Mantenimiento", texto: "Aplique crema neutra de zapatos cada dos meses para hidratar el bolso o el producto para evitar que se reseque el cuero, luego pula el producto con un paño de franela seco para darle un acabado brillante. Para cuero gamuzado, pasar un cepillo en seco, nunca mojar este cuero." },
            { titulo: "Almacenamiento", texto: "Guarde el producto en una bolsa de tela cuando no lo utilice para evitar que se empolve o ensucie, nunca en bolsa plástica. Colocarlo en un lugar seco, oscuro y fresco." },
          ],
        },
      },
    ],
  },
  {
    slug: "otros",
    nombre: "Otros",
    portada: "/media/sitio/materiales-otros.jpg",
    resumen: "Bolivianita, peltre y fieltro.",
    secciones: [
      {
        material: {
          titulo: "Bolivianita",
          imagen: "/media/sitio/otros-bolivianita.jpg",
          parrafos: [
            "Bolivianita o Ametrino es un cuarzo inusual donde la amatista (lila) y el citrino (amarillo) se forman juntos en el mismo cristal. La mina Anahí en Bolivia es la única fuente de esta gema en el Mundo.",
          ],
        },
        cuidados: {
          titulo: "Cuidados",
          subtitulo: "para las joyas con piedra boliviana",
          items: [
            { titulo: "Precauciones", texto: "Evitar el contacto de las joyas con agentes químicos contenidos en productos de limpieza del hogar, cuidado personal, perfumes, agua de piscina, etc." },
            { titulo: "Prevención", texto: "No usar joyas cuando se realiza trabajos manuales (cocina, jardinería, limpieza del hogar, etc.) ni al bañarse o al lavarse manos." },
            { titulo: "Tratamiento de manchas", texto: "Para eliminar aceites y restos de jabón, limpiar con un cepillo suave mojado con agua tibia y un detergente suave, luego enjuagar con agua corriente." },
          ],
        },
      },
      {
        material: {
          titulo: "Peltre",
          imagen: "/media/sitio/otros-peltre.jpg",
          parrafos: [
            "El peltre que utiliza nuestro productor Imperial Silver, está compuesto por estaño (94%) materia principal además que le da el color, cobre (3%) se encarga de darle el brillo a la pieza, y antimonio (3%) se encarga de la dureza. No contienen plomo, certificación garantizada por la empresa Alex Stewart, quienes dan cuenta de que son productos que pueden utilizarse para colocar alimentos y se pueden exportar sin ningún problema.",
            "Nuestra selección en peltre, son productos totalmente elaborados a mano, la materia prima, que es el estaño, es recogida de las minas de Oruro que es el principal productor de la misma. Los obreros son orfebres que se dedican a que cada pieza sea única.",
          ],
        },
        cuidados: {
          titulo: "Cuidados",
          subtitulo: "para las piezas de peltre",
          items: [
            { titulo: "Lavado", texto: "Lavar la pieza con agua caliente y detergente." },
            { titulo: "Tratamiento de manchas", texto: "Sumergir la pieza y cepillarla con un cepillo para uñas." },
            { titulo: "Secado", texto: "Secar la pieza con un paño suave que no raye." },
          ],
        },
      },
      {
        material: {
          titulo: "Fieltro",
          imagen: "/media/sitio/otros-fieltro.jpg",
          parrafos: [
            "El fieltro es una técnica milenaria cuya materia prima es la lana de oveja. Se trata del primer material textil creado por el hombre, mucho antes de aprender a tejer o hilar. El Fieltro es un textil no tejido, en forma de lámina, cuya característica principal es que para fabricarlo no se teje, es decir, que no surge del cruce entre trama y urdimbre, como ocurre en las telas. El Fieltro se puede moldear por vapor o presión para elaborar zapatillas, sombreros, etc.",
          ],
        },
        cuidados: {
          titulo: "Cuidados",
          subtitulo: "para las piezas de fieltro",
          items: [
            { titulo: "Lavado", texto: "Lavarlo con agua tibia o fría, y a mano." },
            { titulo: "Tratamiento de manchas", texto: "Sumergir la prenda en el agua, removiéndola con la mano durante varios minutos." },
            { titulo: "Secado", texto: "Al terminar, no retorcer el fieltro para escurrir el agua, hacerlo suavemente para quitar el exceso y situar el fieltro sobre una toalla. Se seca lo máximo posible con la toalla y se deja secar en el aire, siempre sobre la toalla y nunca al sol." },
          ],
        },
      },
    ],
  },
];

export const POLITICA = {
  titulo: "Política de cambios y devolución de productos",
  /** El original dice «dentro de los XXX días»: plazo pendiente de definir por Walisuma. */
  plazoDias: null as number | null,
  parrafosIntro: (plazo: string) => [
    `A continuación se detalla la política de devolución de productos de Walisuma, la cual le permite restituir los productos en caso de que usted no se encuentre totalmente satisfecho con su compra, o en caso de que existan defectos, daños o errores en el producto. En cualquiera de los casos, la devolución deberá realizarse dentro de ${plazo} desde la fecha de recepción del producto, siendo responsabilidad del cliente restituir el mismo o ponerse en contacto con Walisuma para hacer conocer la razón que motive la devolución del mismo.`,
    "Usted debe tener en cuenta que el producto a ser devuelto deberá encontrarse sin usar, y en las mismas condiciones y estado en el que fue recibido. Asimismo, debe incluir todas las partes y/o componentes del producto, no debiendo presentar daños, ni signos de uso y/o desgaste.",
  ],
  secciones: [
    {
      titulo: "Devolución de productos defectuosos o dañados",
      texto: "Si el motivo de la devolución se debe a daño y/o defecto del producto, el costo de devolución del producto será asumido por Walisuma. Asimismo, Walisuma asumirá el costo de reenvío del producto para que usted lo reciba en condiciones y forma adecuadas. El costo del envoltorio, en casos de regalo, será cubierto por Walisuma. La misma política es aplicable para cualquier otro servicio o gasto relacionado con el reenvío de su pedido.",
    },
    {
      titulo: "Devolución de productos por envío incorrecto",
      texto: "Si el motivo de la devolución del producto se debe a un envío incorrecto por parte de Walisuma, como ser talla equivocada o producto distinto al solicitado, el costo de devolución del producto será asumido por Walisuma. Asimismo, Walisuma asumirá el costo de reenvío del producto para que usted lo reciba en condiciones y forma solicitadas. El costo del envoltorio, en casos de regalo, será cubierto por Walisuma. La misma política es aplicable para cualquier otro servicio o gasto relacionado con el reenvío del pedido.",
    },
  ],
  procedimiento: [
    "En cualquiera de los casos señalados, la devolución deberá realizarse por el mismo método de envío que utilizó Walisuma para hacerle llegar el producto. Para esto, favor utilizar la siguiente dirección de envío: Walisuma, Calle Claudio Aliaga #1231, Bloque F, San Miguel, La Paz – Bolivia. Telf. 2145704.",
    "De acuerdo a las presentes políticas, si el costo del envío debe ser asumido por Walisuma por defectos, daños o errores en el producto, usted deberá indicar al Courier que el costo de envío será asumido por nosotros. En cualquier otro caso, usted deberá prepagar el costo del envío. Alternativamente, usted podrá devolver personalmente el producto en la misma dirección previamente señalada.",
    "Una vez recibido el producto, Walisuma procederá al reenvío utilizando para esto la misma dirección del primer envío. Será responsabilidad suya informarnos acerca de cualquier cambio en relación a dicha dirección.",
    "Favor ponerse en contacto con Walisuma para comunicarnos su inconveniente y ver la forma de poder ayudarlo: 2145704 – 76767529.",
  ],
};

/**
 * Política de privacidad. Describe lo que el sitio hace de verdad (ver el inventario en el PR):
 * formularios hacia Odoo, carrito en localStorage, QR en sessionStorage, sin cookies de
 * seguimiento ni analítica, y la atención por WhatsApp a cargo del asistente de NovuChat.
 * Si cambia el tratamiento (analítica, nuevos proveedores), actualice el texto y la fecha.
 */
export const PRIVACIDAD = {
  titulo: "Política de privacidad",
  actualizada: "2026-12-30",
  secciones: [
    {
      titulo: "Qué datos recopilamos",
      parrafos: [
        "Formulario de contacto: su nombre, correo electrónico, teléfono (opcional) y el mensaje que nos escribe.",
        "Pedidos: su nombre, correo electrónico, teléfono, dirección y ciudad de entrega, el método de entrega, el número de CI o NIT que indique para la factura (opcional), las notas que agregue y el detalle de los productos que compra.",
        "WhatsApp: su número de teléfono, el nombre de su perfil y el contenido de los mensajes que nos envíe; si nos escribe desde la ficha de un producto, el mensaje incluye el producto consultado.",
        "Datos técnicos: nuestro proveedor de alojamiento registra, por seguridad y durante un plazo limitado, la dirección IP, el navegador y la dirección visitada en cada solicitud. Para limitar intentos abusivos usamos su dirección IP de forma transitoria, sin guardarla.",
        "Para frenar pedidos automatizados, las páginas de pago pueden usar Cloudflare Turnstile, un servicio de Cloudflare, Inc. que comprueba que quien paga es una persona. Para ello Cloudflare recibe su dirección IP, datos técnicos de su navegador y la dirección de la página, que puede incluir el número de su pedido, y usa esas señales también para mejorar su servicio, según su propia política de privacidad. No le enviamos su nombre, sus datos de contacto ni el detalle de su compra.",
        "En su navegador guardamos el carrito de compras (almacenamiento local) y, mientras la pestaña esté abierta, el código QR de su pago y la clave de acceso a su pedido. No usamos cookies de seguimiento, publicidad ni herramientas de analítica.",
      ],
    },
    {
      titulo: "Para qué usamos sus datos",
      parrafos: [
        "Para responder sus consultas, procesar y entregar sus pedidos, gestionar los pagos, atender cambios y devoluciones y cumplir nuestras obligaciones tributarias y comerciales.",
        "No vendemos ni alquilamos sus datos, y no le enviaremos publicidad sin su consentimiento.",
      ],
    },
    {
      titulo: "Atención por WhatsApp",
      parrafos: [
        "Nuestro canal de WhatsApp es operado por NovuChat por encargo de Walisuma y puede responderle un asistente automatizado. Los mensajes viajan por WhatsApp, un servicio de Meta Platforms, Inc., sujeto a sus propias condiciones y política de privacidad.",
        "Usted inicia la conversación. Usamos sus mensajes solo para atender su consulta o su pedido.",
      ],
    },
    {
      titulo: "Con quién compartimos sus datos",
      parrafos: [
        "Solo con quienes nos ayudan a prestar el servicio y en la medida necesaria: nuestro sistema de gestión de ventas, el proveedor del canal de WhatsApp (NovuChat), las entidades que procesan los pagos, los proveedores de infraestructura en la nube que alojan el sitio, el servicio que comprueba que quien paga no es un robot (Cloudflare) y la empresa de transporte que entrega su pedido.",
        "Las entidades de pago (el banco, la pasarela de tarjetas y su intermediario tecnológico) reciben la referencia y el monto del pedido y, cuando la pasarela lo exige, su nombre y correo electrónico. El banco, además, conoce los datos de quien paga desde su propia cuenta bancaria.",
        "Este sitio no recibe ni almacena los datos de su tarjeta ni de su cuenta bancaria: el pago se hace en el entorno de la entidad de pago.",
        "También podemos entregar datos a una autoridad competente cuando la ley lo exija.",
      ],
    },
    {
      titulo: "Cuánto tiempo los conservamos",
      parrafos: [
        "Mientras sean necesarios para la finalidad por la que se recopilaron y durante los plazos que exigen las normas tributarias y comerciales de Bolivia. Luego se eliminan o se anonimizan.",
      ],
    },
    {
      titulo: "Sus derechos",
      parrafos: [
        "Usted puede solicitar el acceso a sus datos, su corrección o actualización, su eliminación y revocar el consentimiento que nos haya dado. Estos derechos se fundan en la Constitución Política del Estado (derecho a la privacidad e intimidad y acción de protección de privacidad), la Ley 164 General de Telecomunicaciones y Tecnologías de Información y Comunicación, y su reglamento (Decreto Supremo 1793).",
      ],
    },
    {
      titulo: "Cómo solicitar la eliminación de sus datos",
      parrafos: [
        "Escríbanos por los medios de la sección «Contacto» indicando en su mensaje que solicita la eliminación de sus datos, junto con el correo electrónico o el número de WhatsApp que usó con nosotros. Verificaremos su identidad, eliminaremos sus datos de nuestros sistemas, pediremos a nuestros proveedores que hagan lo mismo y le confirmaremos cuando esté hecho. Conservaremos solo lo que la ley nos obligue a guardar, como los comprobantes de venta. Los mensajes que WhatsApp conserve se rigen por la política de privacidad de Meta.",
      ],
    },
    {
      titulo: "Seguridad",
      parrafos: [
        "El sitio funciona solo con conexión cifrada (HTTPS) y el acceso a los datos está restringido a las personas y sistemas que los necesitan para atenderle.",
      ],
    },
    {
      titulo: "Menores de edad",
      parrafos: ["Este sitio no está dirigido a menores de 18 años y no recopilamos conscientemente sus datos."],
    },
    {
      titulo: "Cambios a esta política",
      parrafos: ["Si cambiamos esta política, publicaremos la nueva versión en esta página con su fecha de actualización."],
    },
  ],
};

export const NOTICIAS = [
  {
    slug: "cuidado-de-prendas-de-alpaca",
    titulo: "Cuidado de prendas de alpaca",
    fecha: "2021-03-31",
    imagen: "/media/sitio/noticias-cuidado.jpg",
    resumen: "¿Sabías que…? Consejos para que tus prendas de alpaca duren toda la vida.",
    enlace: "/portfolio-item/camelidos/#cuidados",
  },
];

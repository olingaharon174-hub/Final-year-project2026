const bcrypt = require('bcryptjs');
const db = require('./db');

const initialMenuItems = [
  // Appetisers
  { item_name: 'Rolex (Chapati + Egg)', unit_price: 12000, availability: 1, category: 'Appetisers' },
  { item_name: 'Chicken Skewers', unit_price: 15000, availability: 1, category: 'Appetisers' },
  { item_name: 'Samosas (Beef, 3pcs)', unit_price: 5000, availability: 1, category: 'Appetisers' },
  
  // Main Meals
  { item_name: 'Matooke with Beef', unit_price: 18000, availability: 1, category: 'Main Meals' },
  { item_name: 'Grilled Fish (Tilapia)', unit_price: 25000, availability: 1, category: 'Main Meals' },
  { item_name: 'Luwombo (Chicken)', unit_price: 22000, availability: 1, category: 'Main Meals' },
  { item_name: 'Rice and Beans', unit_price: 10000, availability: 1, category: 'Main Meals' },
  
  // Side Dishes
  { item_name: 'French Fries', unit_price: 7000, availability: 1, category: 'Side Dishes' },
  { item_name: 'Steamed Cabbage', unit_price: 4000, availability: 1, category: 'Side Dishes' },
  { item_name: 'Chapati (Single)', unit_price: 3000, availability: 1, category: 'Side Dishes' },
  
  // Beverages
  { item_name: 'Soda (300ml)', unit_price: 3000, availability: 1, category: 'Beverages' },
  { item_name: 'Fresh Passion Juice', unit_price: 6000, availability: 1, category: 'Beverages' },
  { item_name: 'Mineral Water', unit_price: 2000, availability: 1, category: 'Beverages' },
  { item_name: 'African Ginger Tea', unit_price: 4000, availability: 1, category: 'Beverages' },
  
  // Desserts
  { item_name: 'Fruit Salad', unit_price: 8000, availability: 1, category: 'Desserts' },
  { item_name: 'Banana Fritters', unit_price: 6000, availability: 1, category: 'Desserts' }
];

async function runSeed() {
  try {
    console.log('Initializing database tables...');
    await db.initDb();
    console.log('Tables initialized successfully.');

    // 1. Seed Menu Items
    console.log('Checking menu items...');
    const existingItems = await db.query('SELECT COUNT(*) as count FROM menu_items');
    if (existingItems[0].count === 0) {
      console.log('Seeding menu items...');
      for (const item of initialMenuItems) {
        await db.query(
          'INSERT INTO menu_items (item_name, unit_price, availability, category) VALUES (?, ?, ?, ?)',
          [item.item_name, item.unit_price, item.availability, item.category]
        );
      }
      console.log(`Seeded ${initialMenuItems.length} menu items.`);
    } else {
      console.log('Menu items already exist. Skipping menu seed.');
    }

    // 2. Seed Admin User
    console.log('Checking administrator user...');
    const existingAdmins = await db.query('SELECT COUNT(*) as count FROM admins WHERE username = ?', ['admin']);
    if (existingAdmins[0].count === 0) {
      console.log('Seeding admin user...');
      const hashedPassword = await bcrypt.hash('adminpassword', 10);
      await db.query(
        'INSERT INTO admins (username, password, role) VALUES (?, ?, ?)',
        ['admin', hashedPassword, 'admin']
      );
      console.log('Admin user seeded (Username: "admin", Password: "adminpassword").');
    } else {
      console.log('Admin user already exists. Skipping admin seed.');
    }

    console.log('Database seeding finished successfully!');
    process.exit(0);
  } catch (error) {
    console.error('Seeding Failed:', error);
    process.exit(1);
  }
}

runSeed();

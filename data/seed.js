// Seed generator for the formfill-bot `names` table.
// Generates realistic Indian names (first + last) and inserts them via src/db.js.
// No network, no extra dependencies — node built-ins only.
//
// Usage:
//   node data/seed.js [count] [--force]
//     count   how many names the table should hold (default 2000)
//     --force top up to `count` even when the table already has rows
//   Without --force, exits without inserting anything if the table
//   already holds >= count rows.
//
// Reusable from the admin server:
//   const { generateNames } = require('./data/seed');
//   const records = generateNames(500); // [{ first_name, last_name, full_name, gender }]

'use strict';

const { insertNames, countNames } = require('../src/db');

// ---------------------------------------------------------------------------
// Name pools (realistic Indian names; no fake / joke names)
// ---------------------------------------------------------------------------

const MALE_FIRST_NAMES = [
  'Aarav', 'Aaditya', 'Abhay', 'Abhishek', 'Aditya', 'Ajay', 'Akash', 'Aakash',
  'Akshay', 'Aman', 'Amit', 'Anil', 'Ankit', 'Ankur', 'Anuj', 'Arjun', 'Arnav',
  'Arvind', 'Ashish', 'Ashok', 'Atul', 'Avinash', 'Ayush', 'Bhanu', 'Bharat',
  'Bhavesh', 'Bilal', 'Chandan', 'Chirag', 'Danish', 'Darshan', 'Deepak', 'Dev',
  'Devendra', 'Dhruv', 'Dilip', 'Dinesh', 'Faiz', 'Farhan', 'Gaurav', 'Gautam',
  'Girish', 'Harish', 'Harsh', 'Harshit', 'Hemant', 'Himanshu', 'Imran', 'Irshad',
  'Ishaan', 'Jatin', 'Javed', 'Jay', 'Kabir', 'Karan', 'Kartik', 'Kaushik',
  'Kunal', 'Kush', 'Lakhan', 'Lalit', 'Lokesh', 'Mahesh', 'Manav', 'Manish',
  'Manoj', 'Mayank', 'Mohit', 'Mukesh', 'Nadeem', 'Naman', 'Nasir', 'Naveen',
  'Neeraj', 'Nikhil', 'Nitin', 'Om', 'Pankaj', 'Paras', 'Paresh', 'Pradeep',
  'Prakash', 'Pranav', 'Prashant', 'Praveen', 'Rafiq', 'Rahul', 'Raj', 'Rajesh',
  'Rajiv', 'Rakesh', 'Ramesh', 'Ravi', 'Rishi', 'Rizwan', 'Rohan', 'Rohit',
  'Ronak', 'Sachin', 'Sagar', 'Sahil', 'Salman', 'Sameer', 'Sandeep', 'Sanjay',
  'Saurabh', 'Shahid', 'Shashank', 'Shivam', 'Shubham', 'Siddharth', 'Sohail',
  'Sourav', 'Sumit', 'Sunil', 'Suresh', 'Tanmay', 'Tariq', 'Tarun', 'Tejas',
  'Umesh', 'Utkarsh', 'Vaibhav', 'Varun', 'Vikas', 'Vikram', 'Vinay', 'Vinod',
  'Virat', 'Vishal', 'Vivek', 'Wasim', 'Yash', 'Yogesh', 'Yusuf', 'Yuvraj',
  'Zaid', 'Aftab', 'Arif', 'Kunal', 'Ritesh', 'Sanjay', 'Vikash', 'Ansh',
];

const FEMALE_FIRST_NAMES = [
  'Aarti', 'Aishwarya', 'Akansha', 'Alka', 'Amina', 'Amrita', 'Ananya', 'Anita',
  'Anjali', 'Ankita', 'Anushka', 'Aparna', 'Archana', 'Asha', 'Ashwini', 'Ayesha',
  'Ayushi', 'Babita', 'Bharti', 'Bhavna', 'Chandni', 'Chhavi', 'Deepika', 'Devika',
  'Divya', 'Dolly', 'Farah', 'Fatima', 'Garima', 'Gauri', 'Gayatri', 'Geeta',
  'Hema', 'Hina', 'Ishani', 'Ishita', 'Jaya', 'Juhi', 'Jyoti', 'Kajal', 'Kalpana',
  'Kamla', 'Kanika', 'Kavita', 'Kavya', 'Khushi', 'Kiran', 'Komal', 'Kriti',
  'Lakshmi', 'Lalita', 'Madhu', 'Malini', 'Mamta', 'Manisha', 'Mariam', 'Meena',
  'Megha', 'Monika', 'Namrata', 'Nandini', 'Nargis', 'Nazia', 'Neha', 'Nidhi',
  'Nikita', 'Nisha', 'Pallavi', 'Pooja', 'Prachi', 'Pratibha', 'Priya', 'Priyanka',
  'Radha', 'Rani', 'Ranjana', 'Rashmi', 'Reena', 'Rekha', 'Ritu', 'Riya',
  'Rubina', 'Ruchi', 'Rukhsar', 'Saira', 'Salma', 'Sangeeta', 'Sana', 'Sapna',
  'Sarita', 'Seema', 'Shabana', 'Shalini', 'Shikha', 'Shilpa', 'Shivani', 'Shreya',
  'Shruti', 'Simran', 'Smita', 'Sneha', 'Sonali', 'Sonia', 'Sunita', 'Swati',
  'Taniya', 'Tanu', 'Tanvi', 'Uma', 'Usha', 'Vaishali', 'Vandana', 'Varsha',
  'Veena', 'Vidya', 'Yamini', 'Yasmin', 'Zoya', 'Asha', 'Kavya', 'Naina',
  'Pooja', 'Ritika', 'Sana', 'Trisha', 'Vani', 'Zara',
];

const LAST_NAMES = [
  // North / Hindi belt
  'Sharma', 'Verma', 'Gupta', 'Agarwal', 'Agrawal', 'Mishra', 'Tiwari', 'Pandey',
  'Shukla', 'Dubey', 'Trivedi', 'Srivastava', 'Saxena', 'Bhatt', 'Joshi', 'Pant',
  'Pathak', 'Chaturvedi', 'Dwivedi', 'Tripathi', 'Awasthi', 'Sharma', 'Kashyap',
  'Yadav', 'Choudhary', 'Chaudhary', 'Singh', 'Kumar', 'Rajput', 'Thakur', 'Chauhan',
  'Tomar', 'Rathore', 'Solanki', 'Bisht', 'Rawat', 'Negi', 'Rana', 'Bhandari',
  // Punjab / Delhi
  'Kapoor', 'Khanna', 'Malhotra', 'Arora', 'Bhatia', 'Chopra', 'Sethi', 'Anand',
  'Ahuja', 'Bajaj', 'Chawla', 'Grover', 'Narang', 'Sachdeva', 'Talwar', 'Wadhwa',
  'Bhasin', 'Kohli', 'Dhawan', 'Gill', 'Dhillon', 'Sandhu', 'Brar', 'Sidhu',
  'Grewal', 'Maan', 'Cheema', 'Bajwa', 'Anand', 'Mehta', 'Soni', 'Sood',
  // Gujarat / Maharashtra / West
  'Patel', 'Shah', 'Desai', 'Deshmukh', 'Kulkarni', 'Joshi', 'Patil', 'Jadhav',
  'Pawar', 'Shinde', 'More', 'Kadam', 'Sawant', 'Ghorpade', 'Bhosale', 'Chavan',
  'Gandhi', 'Modi', 'Trivedi', 'Dave', 'Vyas', 'Oza', 'Thakkar', 'Parikh',
  'Raval', 'Bhatt', 'Pandya', 'Mehta', 'Nair', 'Menon',
  // Bengal / East
  'Das', 'Ghosh', 'Banerjee', 'Chatterjee', 'Mukherjee', 'Bhattacharya', 'Dutta',
  'Sengupta', 'Chakraborty', 'Roy', 'Saha', 'Mondal', 'Biswas', 'Sarkar', 'Pal',
  'Naskar', 'Halder', 'Bose', 'Mitra', 'Sen', 'Kar', 'Dey', 'Majumdar',
  // South
  'Reddy', 'Naidu', 'Rao', 'Iyer', 'Iyengar', 'Nair', 'Menon', 'Pillai',
  'Nambiar', 'Kurup', 'Varma', 'Chandran', 'Krishnan', 'Subramanian', 'Venkatesh',
  'Gowda', 'Shetty', 'Hegde', 'Rao', 'Murthy', 'Prasad', 'Kulkarni', 'Anand',
  'Chandra', 'Kumar', 'Naik', 'Pai', 'Kamath', 'Bhat', 'Acharya',
  // Muslim / other communities
  'Khan', 'Ali', 'Ahmed', 'Sheikh', 'Ansari', 'Qureshi', 'Malik', 'Siddiqui',
  'Hussain', 'Syed', 'Mirza', 'Pathan', 'Choudhury', 'Begum', 'Rahman', 'Iqbal',
  'Farooqi', 'Kazmi', 'Zaidi', 'Raza', 'Akhtar', 'Hashmi', 'Khan', 'Ali',
  // Central / other
  'Jain', 'Goyal', 'Bansal', 'Mittal', 'Singhal', 'Goel', 'Jindal', 'Maheshwari',
  'Khandelwal', 'Chandak', 'Lodha', 'Toshniwal', 'Purohit', 'Vyas', 'Ojha',
  'Sinha', 'Jha', 'Jaiswal', 'Sahu', 'Maurya', 'Kushwaha', 'Saxena', 'Srivastava',
  'Chandra', 'Verma', 'Sahu', 'Tiwari', 'Agrawal', 'Gupta', 'Sharma',
  // Kashmir / Himachal / Uttarakhand
  'Aggarwal', 'Bhardwaj', 'Chandel', 'Dogra', 'Guleria', 'Jamwal', 'Katoch',
  'Mahajan', 'Raina', 'Tickoo', 'Zutshi', 'Kaul', 'Dhar', 'Sapru', 'Mattoo',
  'Kachroo', 'Haksar', 'Kak', 'Bhan', 'Koul', 'Wali',
  // Coastal Karnataka / Konkan
  'Nayak', 'Prabhu', 'Shenoy', 'Baliga', 'Mallya', 'Kini', 'Kudva',
  // Bengal variants
  'Chowdhury', 'Ganguly', 'Mukhopadhyay', 'Bhattacharyya',
];

// De-duplicate pools (a few names appear in more than one regional group above).
const MALE = [...new Set(MALE_FIRST_NAMES)];
const FEMALE = [...new Set(FEMALE_FIRST_NAMES)];
const LAST = [...new Set(LAST_NAMES)];

const BATCH_SIZE = 500;

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

/**
 * Generate `count` realistic Indian name records.
 * Full names are kept unique via a Set; if the combination pool is
 * exhausted (count > MALE+FEMALE first names x last names), a small number
 * of duplicate full names is allowed rather than looping forever.
 *
 * @param {number} count - how many records to generate
 * @returns {Array<{first_name: string, last_name: string, full_name: string, gender: 'M'|'F'}>}
 */
function generateNames(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const used = new Set();
  const records = [];
  const maxUnique = (MALE.length + FEMALE.length) * LAST.length;
  let attempts = 0;
  // Generous attempt budget: ~50 tries per record, then allow duplicates.
  const maxAttempts = Math.max(n * 50, 1000);

  while (records.length < n) {
    const isMale = Math.random() < 0.5;
    const firstName = pick(isMale ? MALE : FEMALE);
    const lastName = pick(LAST);
    const fullName = `${firstName} ${lastName}`;

    if (used.has(fullName)) {
      attempts++;
      // Pool exhausted (or nearly): accept a duplicate rather than spinning.
      if (attempts > maxAttempts && records.length >= maxUnique) {
        records.push({ first_name: firstName, last_name: lastName, full_name: fullName, gender: isMale ? 'M' : 'F' });
      }
      continue;
    }

    used.add(fullName);
    records.push({ first_name: firstName, last_name: lastName, full_name: fullName, gender: isMale ? 'M' : 'F' });
  }

  return records;
}

module.exports = { generateNames, MALE_FIRST_NAMES: MALE, FEMALE_FIRST_NAMES: FEMALE, LAST_NAMES: LAST };

// ---------------------------------------------------------------------------
// CLI: node data/seed.js [count] [--force]
// ---------------------------------------------------------------------------

if (require.main === module) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const countArg = args.find((a) => a !== '--force');
  const target = countArg === undefined ? 2000 : parseInt(countArg, 10);

  if (!Number.isInteger(target) || target <= 0) {
    console.error('Usage: node data/seed.js [count] [--force]');
    console.error('  count must be a positive integer (default 2000).');
    process.exit(1);
  }

  const existing = countNames();

  if (!force && existing >= target) {
    console.log(`Names table already has ${existing} rows (>= requested ${target}). Nothing to do.`);
    console.log('Pass --force to top up to the requested total.');
    process.exit(0);
  }

  const needed = target - existing;
  const records = generateNames(needed);

  let inserted = 0;
  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    inserted += insertNames(records.slice(i, i + BATCH_SIZE));
  }

  const total = countNames();
  console.log(`Generated: ${records.length} names (${records.filter((r) => r.gender === 'M').length} male, ${records.filter((r) => r.gender === 'F').length} female).`);
  console.log(`Inserted:  ${inserted} names.`);
  console.log(`Total in DB: ${total} names (was ${existing}).`);
}

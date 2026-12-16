'use strict';
// Auto Create auto-fill generators (Smart Bot se liye, 2026-12-16):
// realistic Indian names, valid 18+ DOB, username aur mazboot password.
// Setup ke baad replay me bot ye sab khud banata hai, bina poochhe.

const FIRST_NAMES = [
  'Aarav', 'Aarushi', 'Abhishek', 'Aditi', 'Aditya', 'Aisha', 'Ajay', 'Akash',
  'Akshay', 'Alok', 'Aman', 'Amit', 'Amrita', 'Ananya', 'Anil', 'Anita',
  'Anjali', 'Ankit', 'Ankur', 'Anoop', 'Arjun', 'Arun', 'Asha', 'Ashish',
  'Ashok', 'Avinash', 'Deepak', 'Deepika', 'Devika', 'Dhruv', 'Divya',
  'Farhan', 'Gauri', 'Gaurav', 'Geeta', 'Harsh', 'Harsha', 'Imran', 'Ishita',
  'Jaya', 'Kajal', 'Karan', 'Kavita', 'Kiran', 'Kishore', 'Komal', 'Krishna',
  'Kunal', 'Lakshmi', 'Madhav', 'Mahesh', 'Mamta', 'Manoj', 'Manish', 'Meera',
  'Megha', 'Mohit', 'Monika', 'Mukesh', 'Naina', 'Namrata', 'Naveen', 'Neha',
  'Nikhil', 'Nikita', 'Nilesh', 'Nisha', 'Nitin', 'Pallavi', 'Pankaj', 'Parul',
  'Pooja', 'Poonam', 'Pradeep', 'Pragya', 'Prakash', 'Pranav', 'Prashant',
  'Pratibha', 'Praveen', 'Preeti', 'Priya', 'Priyanka', 'Rahul', 'Rajesh',
  'Rajiv', 'Rakesh', 'Ramesh', 'Rani', 'Ranjit', 'Rashmi', 'Ravi', 'Reema',
  'Rekha', 'Renu', 'Richa', 'Rishi', 'Ritika', 'Ritu', 'Rohan', 'Rohit',
  'Roshni', 'Rubina', 'Sachin', 'Sahil', 'Salman', 'Sameer', 'Sandeep',
  'Sandhya', 'Sanjay', 'Sanjeev', 'Sanjiv', 'Sapna', 'Sarika', 'Sarita',
  'Satish', 'Saurabh', 'Seema', 'Shabana', 'Shailesh', 'Shalini', 'Shankar',
  'Shanti', 'Sharad', 'Shashank', 'Sheetal', 'Shikha', 'Shilpa',
  'Shivam', 'Shobha', 'Shruti', 'Shubham', 'Shweta', 'Siddharth', 'Simran',
  'Smita', 'Sneha', 'Sohail', 'Sonal', 'Sonali', 'Sonam', 'Sonia', 'Sourav',
  'Subhash', 'Sudha', 'Sudhir', 'Sujata', 'Suman', 'Sumit', 'Sunil', 'Sunita',
  'Suraj', 'Suresh', 'Surya', 'Sushma', 'Swapnil', 'Swati', 'Tanvi', 'Tarun',
  'Tejas', 'Uday', 'Uma', 'Umesh', 'Vaibhav', 'Vaishali', 'Vandana', 'Varun',
  'Vasudha', 'Veena', 'Vidya', 'Vijay', 'Vikas', 'Vikram', 'Vimal', 'Vinay',
  'Vinita', 'Vinod', 'Vipin', 'Vipul', 'Viral', 'Virendra', 'Vishal',
  'Vishnu', 'Vivek', 'Yash', 'Yogesh', 'Yogita', 'Zoya',
];

const LAST_NAMES = [
  'Agarwal', 'Ahmed', 'Ali', 'Anand', 'Ansari', 'Arora', 'Awasthi', 'Bajaj',
  'Banerjee', 'Bansal', 'Bhatt', 'Bhattacharya', 'Bhosale', 'Bose', 'Chandra',
  'Chatterjee', 'Chaudhary', 'Chauhan', 'Chavan', 'Chawla', 'Chopra',
  'Choudhary', 'Das', 'Desai', 'Deshmukh', 'Deshpande', 'Devi', 'Dey',
  'Dhawan', 'Dubey', 'Dwivedi', 'Fernandes', 'Garg', 'Ghosh', 'Gill',
  'Goswami', 'Goyal', 'Grover', 'Gupta', 'Iyer', 'Jadhav', 'Jain', 'Jaiswal',
  'Jha', 'Joshi', 'Kadam', 'Kale', 'Kamble', 'Kapoor', 'Kaur', 'Kaushik',
  'Khan', 'Khanna', 'Khatri', 'Kulkarni', 'Kumar', 'Kumari', 'Lal', 'Mahajan',
  'Mahato', 'Mahto', 'Malhotra', 'Malik', 'Mandal', 'Mane', 'Mehta', 'Menon',
  'Mishra', 'Mitra', 'Modi', 'Mohanty', 'More', 'Mukherjee', 'Mukhopadhyay',
  'Naidu', 'Nair', 'Namboodiri', 'Narayan', 'Nath', 'Nayak', 'Negi', 'Pal',
  'Panda', 'Pandey', 'Pandit', 'Pant', 'Parikh', 'Parmar', 'Patel', 'Pathak',
  'Patil', 'Patnaik', 'Pawar', 'Pillai', 'Pradhan', 'Prasad', 'Purohit',
  'Qureshi', 'Rai', 'Raj', 'Rajput', 'Ram', 'Rana', 'Rane', 'Ranjan', 'Rao',
  'Rastogi', 'Rathore', 'Raut', 'Rawat', 'Reddy', 'Roy', 'Saha', 'Sahoo',
  'Sahu', 'Saini', 'Sajid', 'Salvi', 'Samanta', 'Sarkar', 'Sastry', 'Saxena',
  'Sen', 'Sengupta', 'Sethi', 'Shah', 'Shaikh', 'Shastri', 'Sheikh',
  'Shetty', 'Shinde', 'Shukla', 'Siddiqui', 'Singh', 'Sinha', 'Soni',
  'Srinivasan', 'Srivastava', 'Subramanian', 'Sultan', 'Suman', 'Sundaram',
  'Suri', 'Swamy', 'Talwar', 'Tambe', 'Tandon', 'Taneja', 'Thakur', 'Thapa',
  'Thomas', 'Tiwari', 'Tomar', 'Tripathi', 'Trivedi', 'Tyagi', 'Upadhyay',
  'Vaidya', 'Vaishnav', 'Varma', 'Varshney', 'Vashisht', 'Vaze', 'Venkatesh',
  'Verma', 'Vij', 'Vijayan', 'Vinod', 'Vishwakarma', 'Vora', 'Vyas', 'Wadhwa',
  'Waghmare', 'Walia', 'Wankhede', 'Warrier', 'Yadav', 'Yagnik', 'Yasmin',
  'Zaidi', 'Zaveri',
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function randomName() {
  const first = pick(FIRST_NAMES);
  const last = pick(LAST_NAMES);
  return { first, last, full: `${first} ${last}` };
}

// Valid 18+ DOB, random age 21-35 (safely above 18 on any run date).
function randomDob(now = new Date()) {
  const age = 21 + Math.floor(Math.random() * 15); // 21..35
  const year = now.getFullYear() - age;
  const month = 1 + Math.floor(Math.random() * 12); // 1..12
  const maxDay = new Date(year, month, 0).getDate();
  const day = 1 + Math.floor(Math.random() * maxDay);
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return {
    day, month, year, age,
    iso: `${year}-${mm}-${dd}`,
    ddmmyyyy: `${dd}/${mm}/${year}`,
    mmddyyyy: `${mm}/${dd}/${year}`,
  };
}

// Format a generated DOB for a text field based on its placeholder hint.
function formatDobForField(dob, field) {
  if (field.type === 'date') return dob.iso;
  const hint = `${field.placeholder || ''} ${field.label || ''}`.toLowerCase();
  if (/yyyy\s*[-/.]\s*mm\s*[-/.]\s*dd/.test(hint)) return dob.iso;
  if (/mm\s*[-/.]\s*dd\s*[-/.]\s*yyyy/.test(hint)) return dob.mmddyyyy;
  return dob.ddmmyyyy; // default DD/MM/YYYY
}

// Username naam se banta hai + chhota random hissa, taaki har account
// alag ho aur site ke aam username niyam (chhote akshar, dot, number)
// me fit ho.
function randomUsername(name) {
  const base = `${(name && name.first) || pick(FIRST_NAMES)}.${(name && name.last) || pick(LAST_NAMES)}`
    .toLowerCase().replace(/[^a-z.]/g, '');
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base}.${suffix}`.slice(0, 30);
}

// Mazboot password: bade/chhote akshar + number + nishan, 12 character.
// Site ke aam niyam (8+, number, bada akshar, special) pure hote hain.
function randomPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%&*!';
  const all = upper + lower + digits + symbols;
  let pw = pick(upper.split('')) + pick(lower.split('')) + pick(digits.split('')) + pick(symbols.split(''));
  while (pw.length < 12) pw += all[Math.floor(Math.random() * all.length)];
  return pw.split('').sort(() => Math.random() - 0.5).join('');
}

module.exports = { FIRST_NAMES, LAST_NAMES, randomName, randomDob, formatDobForField, randomUsername, randomPassword };

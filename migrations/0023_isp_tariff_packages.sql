-- ISP monthly tariff packages from the supplied tariff sheet.
-- Preserve existing packages and make repeated deployments idempotent.
INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 10 Mbps',10,300,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 10 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 15 Mbps',15,400,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 15 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 30 Mbps',30,500,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 30 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 40 Mbps',40,525,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 40 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 50 Mbps',50,600,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 50 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 60 Mbps',60,700,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 60 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 70 Mbps',70,800,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 70 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 80 Mbps',80,900,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 80 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 90 Mbps',90,1000,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 90 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 100 Mbps',100,1050,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 100 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 110 Mbps',110,1100,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 110 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 120 Mbps',120,1200,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 120 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 130 Mbps',130,1300,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 130 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 140 Mbps',140,1400,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 140 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 150 Mbps',150,1500,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 150 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 160 Mbps',160,1600,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 160 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 170 Mbps',170,1700,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 170 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 180 Mbps',180,1800,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 180 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 190 Mbps',190,1900,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 190 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 200 Mbps',200,2000,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 200 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 220 Mbps',220,2100,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 220 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 225 Mbps',225,2200,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 225 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 230 Mbps',230,2300,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 230 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 240 Mbps',240,2400,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 240 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 250 Mbps',250,2500,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 250 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 260 Mbps',260,2600,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 260 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 270 Mbps',270,2700,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 270 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 280 Mbps',280,2800,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 280 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 290 Mbps',290,2900,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 290 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 300 Mbps',300,3000,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 300 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 310 Mbps',310,3100,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 310 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 320 Mbps',320,3200,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 320 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 330 Mbps',330,3300,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 330 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 340 Mbps',340,3400,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 340 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 350 Mbps',350,3500,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 350 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 360 Mbps',360,3600,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 360 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 370 Mbps',370,4000,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 370 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 380 Mbps',380,4500,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 380 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 500 Mbps',500,10400,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 500 Mbps'));

INSERT INTO packages(name,speed_mbps,price,duration_days,description,is_active)
SELECT 'ISP 1024 Mbps',1024,20880,30,'Monthly shared internet plan · Maximum contention ratio 1:8',1
WHERE NOT EXISTS (SELECT 1 FROM packages WHERE lower(name)=lower('ISP 1024 Mbps'));

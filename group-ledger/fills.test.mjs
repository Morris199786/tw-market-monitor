import test from 'node:test';
import assert from 'node:assert/strict';
import {parseFills} from './fills.mjs';

test('positive share quantities are purchases and preserve the reported amounts', () => {
  assert.deepEqual(parseFills(' 1234\n25.5*1000，25536\n24*250，6020\n'), {
    ticker:'1234', side:'buy', lines:[
      {price:25.5, shares:1000, amount:25536},
      {price:24, shares:250, amount:6020}
    ], shares:1250, amount:31556
  });
});

test('resolve positive whole lots, fractional lots and individual shares per row', () => {
  assert.deepEqual(parseFills('00002B\n30.5*6，183260\n31*0.125，3895\n33*40，1340'), {
    ticker:'00002B', side:'buy', shares:6165, amount:188495, lines:[
      {price:30.5, shares:6000, amount:183260},
      {price:31, shares:125, amount:3895},
      {price:33, shares:40, amount:1340}
    ]
  });
  assert.equal(parseFills('1234\n12＊０．００１，12').shares, 1);
  assert.equal(parseFills('1234\n12*2，24,034').shares, 2000);
  assert.equal(parseFills('1234\n12*2,000，24,034').shares, 2000);
});

test('full-width text, CRLF, ETF suffixes, separators, and cent precision', () => {
  const p = parseFills('００００１Ａ\r\n１，０００．５ ＊ １，０００，１，０００，５００．１０\r\n1,000.5 × 2, 2,001.20');
  assert.equal(p.ticker, '00001A');
  assert.equal(p.shares, 1002);
  assert.equal(p.amount, 1002501.30);
  assert.deepEqual(p.lines[0], {price:1000.5, shares:1000, amount:1000500.1});
  assert.equal(parseFills('1234\n100x1,234,123,400').shares, 1234);
  assert.equal(parseFills('1234\n0.10*1,0.10\n0.20*1,0.20').amount, 0.3);
});

test('ignore unrelated messages and reject malformed batches in full', () => {
  for (const input of [null, 1234, '持股', '1234', '1234 今天買嗎', '今天\n10*1,10',
    '1234\n10*1,10\n其他文字', '1234\n10*1,10\n\n20*2,40',
    '1234\n10*1,10\n2345\n10*2,20', '1234\n10*1,10\n20*1']) {
    assert.equal(parseFills(input), null, input);
  }
});

test('reject unsafe values, invalid grouping, fractions of shares and partial rows', () => {
  for (const row of ['10*0,10','-1*1,1','1*1,-1','1*1,0','1*1.5,1','1*1,1.123',
    '10*1,1e2','10*1,NaN','10*1,1,01','10*1,10%','10*1,,10','1,00*1,100',
    '1*9007199254740993,1','1000000000*1000000000,1','1*1,9999999999999999',
    '1*1,50000000000000\n1*1,50000000000000']) {
    assert.equal(parseFills('1234\n' + row), null, row);
  }
});

test('negative ticket quantities are sales, including exact fractional lots and an ETF suffix',()=>{
  const input='00001A\n20*-12，239400\n20.05*-0.2，3985';
  assert.deepEqual(parseFills(input),{ticker:'00001A',side:'sell',shares:12200,amount:243385,
    lines:[{price:20,shares:12000,amount:239400},{price:20.05,shares:200,amount:3985}]});
  assert.equal(parseFills('1234\n21＊－０．００１，20').shares,1);
  assert.equal(parseFills('1234\n10 × −0.101，1,006').shares,101);
  assert.equal(parseFills('1234\n10*-2,19,960').shares,2000);
  assert.equal(parseFills('1234\n10*-2,000，19,960').shares,2000);
  assert.equal(parseFills('1234\n10*-50，498').shares,50);
});

test('mixed direction, invalid quantities and unresolved units reject the entire ticket',()=>{
  for (const s of ['-0，1999','--1，10000','-0.0001，1','-12，1200','-0.1，-990',
    '12，1200','0.1，10','0.0001，1','1，10000\n50*0.1，50',
    '-1，10000\n50*20，1000','1，10\n50*-1，49800']) {
    assert.equal(parseFills('1234\n10*'+s),null,s);
  }
});
